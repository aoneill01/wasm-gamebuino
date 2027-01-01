# WebAssembly Gamebuino Emulator

This is an emulator for the [Gamebuino Meta](https://gamebuino.com/). It is a port of [gamebuino-meta](https://github.com/aoneill01/gamebuino-emulator) to Rust + WebAssembly.

## Example

[http://games.aoneill.com/wasm-proto/](http://games.aoneill.com/wasm-proto/)

## Usage

```html
<gamebuino-emulator
    src="https://raw.githubusercontent.com/aoneill01/meta-solitaire/master/binaries/Solitaire/SOLITAIRE.BIN"
></gamebuino-emulator>

<script
    src="https://unpkg.com/@aoneill01/wasm-gamebuino"
    type="module"
></script>
```

### Attributes

| Attribute    | Description                                                              |
| ------------ | ------------------------------------------------------------------------ |
| `src`        | URL of the game's `.bin` file                                            |
| `background` | Console style: `1` (default), `2`, or `none` for only the screen         |
| `labels`     | Show the keyboard key for each button over the console                   |
| `fullscreen` | Fill the browser window                                                  |

### Properties and methods

| Name                    | Description                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `start(buffer)`         | Load a game from an `ArrayBuffer`. Resolves to `true` if it started                 |
| `pause()`, `resume()`   | Pause or resume the game; `paused` has the current state                            |
| `restart()`             | Restart the current game                                                            |
| `volume`, `muted`       | Volume from 0 to 1, and whether sound is off                                        |
| `screenshot()`          | PNG data URL of the game's screen                                                   |

### Events

`gamebuino-loading`, `gamebuino-loaded`, `gamebuino-pause`, `gamebuino-resume`, and `gamebuino-error`, which has the reason in `event.detail.message`.

## Building

### Pre-requisisites

-   [Rust](https://www.rust-lang.org/tools/install)
-   [wasm-pack](https://rustwasm.github.io/wasm-pack/installer/)
-   [npm](https://www.npmjs.com/get-npm)

```
npm run start
```
