# Fog Helper

A web app for light fog. It runs in the browser, with no install, server or build step.

- **Driver:** voice only. Before setting off, choose how far you can see; it speaks when GPS speed is above what you could stop from in that distance. It also says when GPS is lost.
- **Passenger:** live camera view with haze reduced.
- **Parked:** the same view, hidden whenever the car moves or its speed is unknown.
- **Photo or video:** try the filter on a file.

## Limits

It can't see through fog. It raises the contrast of faint detail the camera already captured. People, animals and vehicles the camera can't pick up stay invisible, even when the picture looks clear. The driver should never use the picture. The speed alert relies on the visibility you enter, and doesn't know about bends, traffic or speed limits.

Not yet tested on a real phone or in real fog.

## Run

`npm start`, then open http://localhost:8080. `npm test` runs the speed-logic tests.
Phones allow the camera and GPS only over https, so publish the folder to any static https host.

## How it works

- `js/dehaze.js`: dark channel prior (He, Sun, Tang 2011) with a fast guided filter (He, Sun 2015), in WebGL 2.
- `js/speed.js`: `distance = speed × 2.5 s + speed² / (2 × deceleration)`, using 3.43 m/s² (dry or wet) or 1.5 m/s² (ice), and the short end of the chosen visibility range.
