// Live haze removal on the GPU (WebGL 2).
// Day: dark channel prior (He, Sun, Tang 2011) + fast guided filter (He, Sun 2015).
// Night: every lamp lights its own patch of fog, so there is no single fog colour to remove. Instead the
// guided filter splits off the smooth glow, which is turned down while the faint detail on it is raised.
const VS = `#version 300 es
out vec2 uv; void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); uv=p; gl_Position=vec4(p*2.-1.,0,1); }`;
const HEAD = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; const vec3 L=vec3(.299,.587,.114);`;
const FS = {
  copy: `uniform sampler2D s; void main(){ o=vec4(texture(s,vec2(uv.x,1.-uv.y)).rgb,1); }`,
  luma: `uniform sampler2D s; void main(){ float y=dot(texture(s,uv).rgb,L); o=vec4(y,y,0,1); }`,
  dark: `uniform sampler2D s; uniform vec3 A; void main(){ vec3 c=texture(s,uv).rgb; vec3 n=c/A; o=vec4(min(n.r,min(n.g,n.b)),dot(c,L),0,1); }`,
  min: `uniform sampler2D s; uniform vec2 d; void main(){ vec4 c=texture(s,uv); float m=c.r; for(int i=-4;i<=4;i++) m=min(m,texture(s,uv+d*float(i)).r); o=vec4(m,c.g,0,1); }`,
  prod: `uniform sampler2D s; void main(){ vec2 c=texture(s,uv).rg; o=vec4(c.g,c.r,c.g*c.g,c.g*c.r); }`,
  box: `uniform sampler2D s; uniform vec2 d; void main(){ vec4 c=vec4(0); for(int i=-10;i<=10;i++) c+=texture(s,uv+d*float(i)); o=c/21.; }`,
  coef: `uniform sampler2D s; uniform float eps; void main(){ vec4 m=texture(s,uv); float a=(m.a-m.r*m.g)/(max(m.b-m.r*m.r,0.)+eps); o=vec4(a,m.g-a*m.r,m.r,1); }`,
  final: `uniform sampler2D s,ab; uniform vec3 A; uniform float k,split; uniform vec2 px;
  void main(){
    vec2 v=vec2(uv.x,1.-uv.y); vec3 c=texture(s,v).rgb;
    if(uv.x<split){ o=vec4(c,1); return; }
    vec3 g=texture(ab,uv).rgb; float y=dot(c,L);
    float t=clamp(1.-.95*k*clamp(g.r*y+g.g,0.,1.),.18,1.);
    vec3 j=(c-A)/t+A;
    // Sharpen lightly, less where fog is thick: there it would only amplify noise.
    float n=dot(texture(s,v+vec2(px.x,0)).rgb+texture(s,v-vec2(px.x,0)).rgb+texture(s,v+vec2(0,px.y)).rgb+texture(s,v-vec2(0,px.y)).rgb,L)*.25;
    j+=(y-n)*k*.6*t;
    j=pow(clamp(j,0.,1.),vec3(1.-.2*k));   // lift: haze removal darkens the picture
    o=vec4(j,1);
  }`,
  night: `uniform sampler2D s,ab; uniform float k,split; uniform vec2 px;
  float Y(vec2 p){ return dot(texture(s,p).rgb,L); }
  void main(){
    vec2 v=vec2(uv.x,1.-uv.y); vec3 c=texture(s,v).rgb;
    if(uv.x<split){ o=vec4(c,1); return; }
    vec3 g=texture(ab,uv).rgb; float y=dot(c,L), glow=g.r*y+g.g;
    float m=(y*4.+(Y(v+vec2(px.x,0))+Y(v-vec2(px.x,0))+Y(v+vec2(0,px.y))+Y(v-vec2(0,px.y)))*2.
      +Y(v+px)+Y(v-px)+Y(v+vec2(px.x,-px.y))+Y(v+vec2(-px.x,px.y)))/16.;
    float d=m-(g.r*m+g.g); d=sign(d)*max(abs(d)-.004,0.);           // ignore differences as small as noise
    float base=glow<.2?glow:.2+(glow-.2)*(1.-.4*k);
    float n=mix(y,base+d*(1.+4.*k*smoothstep(.1,.3,glow)),step(.001,k));
    float f=clamp(n,0.,1.)/max(y,.02);
    // Brake lights matter most: give back the red that turning the glow down would take away.
    // Adding it in proportion leaves no visible edge around the light.
    float red=max(c.r-max(c.g,c.b),0.);
    o=vec4(clamp(c*f+vec3(red*max(1.-f,0.),0,0),0.,1.),1);
  }`
};
const W = 256;

export class Dehazer {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser has no WebGL 2, so it cannot process live video.');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float'))
      throw new Error('This device\'s graphics chip cannot run the haze filter.');
    this.canvas = canvas; this.maxW = 1280; this.A = [.85, .85, .85]; this.lastAir = -Infinity; this.night = false;
    this.p = Object.fromEntries(Object.entries(FS).map(([n, f]) => [n, this.program(HEAD + f)]));
    this.src = this.texture(); this.small = null;
    gl.bindVertexArray(gl.createVertexArray());
  }
  program(fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); gl.attachShader(p, s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
    }
    gl.linkProgram(p); return { p, u: {} };
  }
  texture() {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [['MIN_FILTER', 'LINEAR'], ['MAG_FILTER', 'LINEAR'], ['WRAP_S', 'CLAMP_TO_EDGE'], ['WRAP_T', 'CLAMP_TO_EDGE']])
      gl.texParameteri(gl.TEXTURE_2D, gl['TEXTURE_' + k], gl[v]);
    return t;
  }
  target(w, h, half) {
    const gl = this.gl, t = this.texture(), f = gl.createFramebuffer();
    gl.texImage2D(gl.TEXTURE_2D, 0, half ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, w, h };
  }
  pass(name, out, uniforms) {
    const gl = this.gl, { p, u } = this.p[name]; gl.useProgram(p);
    let unit = 0;
    for (const [k, v] of Object.entries(uniforms)) {
      const loc = u[k] ??= gl.getUniformLocation(p, k);
      if (typeof v === 'number') gl.uniform1f(loc, v);
      else if (Array.isArray(v)) gl['uniform' + v.length + 'fv'](loc, v);
      else { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v); gl.uniform1i(loc, unit++); }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.f : null);
    gl.viewport(0, 0, out ? out.w : this.canvas.width, out ? out.h : this.canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /** Fog colour: mean of the haziest 1% of pixels, smoothed over time so the picture doesn't flicker. */
  airlight(now) {
    if (now - this.lastAir < 400) return;
    const first = this.lastAir === -Infinity; this.lastAir = now;
    const gl = this.gl, { w, h, f } = this.small.rgb, d = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, d);
    const hist = new Uint32Array(256), m = i => Math.min(d[i], d[i + 1], d[i + 2]);
    for (let i = 0; i < d.length; i += 4) hist[m(i)]++;
    let cut = 255, n = 0; while (cut > 0 && (n += hist[cut]) < w * h * .01) cut--;
    const s = [0, 0, 0]; let c = 0;
    for (let i = 0; i < d.length; i += 4) if (m(i) >= cut) { s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; c++; }
    // Upper half = sky. Fog lit by daylight is bright all over; at night it is dim except around lamps.
    const sky = []; for (let i = d.length / 2 & ~3; i < d.length; i += 16) sky.push(d[i] * .299 + d[i + 1] * .587 + d[i + 2] * .114);
    const mid = sky.sort((a, b) => a - b)[sky.length >> 1] / 255;
    if (mid < (first ? .6 : .55)) this.night = true; else if (first || mid > .65) this.night = false;
    const mix = first ? 1 : .15, grey = (s[0] + s[1] + s[2]) / 3;
    // Fog is nearly grey. Pull the estimate that way so a blue sky doesn't tint the road brown.
    this.A = this.A.map((a, i) => a + (Math.max(.4, (s[i] * .3 + grey * .7) / c / 255) - a) * mix);
  }
  /** mode: 'auto' | 'day' | 'night' */
  render(source, sw, sh, strength, split, now, mode = 'auto') {
    const gl = this.gl; if (gl.isContextLost() || !sw || !sh) return false;
    const scale = Math.min(1, this.maxW / Math.max(sw, sh)), cw = Math.round(sw * scale), ch = Math.round(sh * scale);
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
    const h = Math.max(1, Math.round(W * sh / sw));
    if (!this.small || this.small.rgb.h !== h) {
      for (const x of Object.values(this.small ?? {})) { gl.deleteTexture(x.t); gl.deleteFramebuffer(x.f); }
      this.small = { rgb: this.target(W, h), a: this.target(W, h, true), b: this.target(W, h, true) };
      this.lastAir = -Infinity;
    }
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const { rgb, a, b } = this.small, x = [1 / W, 0], y = [0, 1 / h], A = () => this.A;
    this.pass('copy', rgb, { s: this.src }); this.airlight(now);
    const night = mode === 'auto' ? this.night : mode === 'night';
    if (night) this.pass('luma', a, { s: rgb.t });
    else {
      this.pass('dark', a, { s: rgb.t, A: A() });
      this.pass('min', b, { s: a.t, d: x }); this.pass('min', a, { s: b.t, d: y });
    }
    this.pass('prod', b, { s: a.t });
    this.pass('box', a, { s: b.t, d: x }); this.pass('box', b, { s: a.t, d: y });
    this.pass('coef', a, { s: b.t, eps: night ? .008 : .002 });
    this.pass('box', b, { s: a.t, d: x }); this.pass('box', a, { s: b.t, d: y });
    const px = [1 / cw, 1 / ch];
    if (night) this.pass('night', null, { s: this.src, ab: a.t, k: strength, split, px });
    else this.pass('final', null, { s: this.src, ab: a.t, A: A(), k: strength, split, px });
    return true;
  }
}
