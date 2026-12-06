# osc-web

The web GUI for [OpenServoCore](https://github.com/OpenServoCore) servos. It talks to an osc-adapter over WebUSB through `@openservocore/client`, the wasm build of [osc-client](https://github.com/OpenServoCore/osc-client) in [osc-client-web](https://github.com/OpenServoCore/osc-client-web). Connect the adapter, discover the servos on the bus, and read or write their control tables from the browser.

WebUSB only exists in Chromium-based browsers, so this runs in Chrome (and Edge, Brave, Arc); Firefox and Safari cannot open the adapter. To run it you need Node 26, the Rust nightly toolchain with the `wasm32-unknown-unknown` target, and `wasm-pack`. Clone [osc-client-web](https://github.com/OpenServoCore/osc-client-web), [osc-ident-web](https://github.com/OpenServoCore/osc-ident-web) and, for the tests' data, [osc-client](https://github.com/OpenServoCore/osc-client) and [osc-ident](https://github.com/OpenServoCore/osc-ident) next to this repo, then `npm run wasm` to build the bindings, `npm ci`, and `npm run dev`. The bindings are local-path dependencies (`file:../osc-client-web` and `file:../osc-ident-web`) until the packages are published, which is why the sibling checkouts are required and why `npm run wasm` has to run before `npm ci`.

The app reads a servo's control table through a descriptor. A descriptor is one JSON file per table layout, kept in [osc-servo-abi](https://github.com/OpenServoCore/osc-servo-abi) under `descriptors/osc-servo/<major>.<minor>.json`. A build fetches them from that repo's `main` branch on GitHub. The dev server and the unit tests read them from a checkout of osc-servo-abi next to this repo as `../osc-servo-abi`. `VITE_DESCRIPTOR_BASE` replaces the base URL the app fetches them from, in a build and in the dev server.

## Without hardware

Open the dev server with `?sim=1,2,3` (any comma-separated list of servo ids; bare `?sim` gives ids 1 and 2) to drive a simulated fleet instead of an adapter. The servos run inside the wasm module, so every page works the same way it does on the bus. Every simulated servo boots calibrated, identified and saved; `&virgin=2` boots the named ids factory-fresh instead, the way a servo comes off the line.

## Tests

`npm test` runs the unit tests, `npm run test:e2e` runs the browser tests headless against the dev server, and `npm run test:e2e:ui` opens the Playwright UI to watch them.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
