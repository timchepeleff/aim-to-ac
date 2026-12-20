# AC Car Creator

Re-tunes an Assetto Corsa car to a real one, from AiM data-logger laps and a dyno run. Runs entirely in
the browser: nothing is uploaded.

    npm install
    npm run dev        # http://localhost:5173
    npm run build      # static site in dist/, host anywhere

## What it does

Pick a base car folder, AiM CSV exports and a dyno file (Dynojet WinPEP 8 `.wp8`, or text/CSV; or type
peak power and torque). It writes a new car folder as a zip:

- weight, torque curve, rev limiter, gear ratios and final drive
- alignment (camber, toe through the base car's steering geometry)
- downforce and drag from wing data, with a chosen front/rear balance
- tyre friction scaled until the whole car corners as hard as the logs show, speed by speed
- brake torque sized 12 % over the tyre limit, or capped at the hardest logged stop
- optionally another car's sound

The 3D model, suspension rates and geometry, tyre thermal model and everything else stay the base car's.

## Limits

- Nothing has been validated in the game. Drive a logged track and compare.
- The toe sign convention and the reading of `MAX_TORQUE` as per-wheel are inferred from car files, not documented.
- Cornering comes from the logger's accelerometers (mount found from the data, body roll removed); logs
  without them fall back to the GPS path, which counts banking as grip.
- Downforce is flat: no change with ride height, pitch or wing angle.

## Code

- `src/core/` the fit and the file writing: `aim` (CSV), `logfit` (grip envelope), `torque` (dyno), `acd`
  (data.acd), `accar` (car model), `retune`, `zip`.
- `src/main.ts`, `src/charts.ts`, `src/style.css` the page.
- `scripts/verify.ts` compares the output with a car made by the Swift reference implementation
  (`lapsim-cli --ac-retune`), file by file.
