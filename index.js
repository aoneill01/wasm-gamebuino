import init, { Gamebuino } from "./pkg/wasm_gamebuino.js";
import background1 from "./background1.js";
import background2 from "./background2.js";

let memory;
let loadWasmPromise = init().then(wasm => {
    memory = wasm.memory;
});

const keymap = [
    [83, 40], // down
    [65, 81, 37], // left
    [68, 39], // right
    [87, 90, 38], // up
    [74], // A
    [75], // B
    [85], // MENU
    [73] // HOME
];

const dpadX = 109;
const dpadY = 206;
const dpadDist = 87;

const aX = 639;
const aY = 223;

const bX = 716;
const bY = 189;

const menuX = 287;
const menuY = 372;

const homeX = 495;
const homeY = 372;

const btnDist = 40;

// Size of the console artwork; the button positions above are in its coordinates
const consoleWidth = 788;
const consoleHeight = 428;

const programOffset = 0x4000;
const maxProgramSize = 0x40000 - programOffset;

// Keyboard hints shown over the console when the "labels" attribute is present
const keyLabels = [
    ["W", dpadX, dpadY - 46],
    ["A", dpadX - 46, dpadY],
    ["S", dpadX, dpadY + 46],
    ["D", dpadX + 46, dpadY],
    ["J", aX, aY],
    ["K", bX, bY],
    ["U", menuX, menuY],
    ["I", homeX, homeY]
];

const percent = (value, total) => `${(value / total) * 100}%`;

// True when the element being typed in needs the key itself
function wantsKey(element) {
    if (!element || !element.matches) return false;
    return (
        element.isContentEditable ||
        element.matches(
            "textarea, select, input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=file])"
        )
    );
}

// The emulator can't recover from running arbitrary data, so check that the
// vector table looks like a Gamebuino META program before loading it.
function checkProgram(bytes) {
    if (bytes.length > maxProgramSize) {
        throw new Error("The file is too large to be a Gamebuino META game.");
    }
    if (bytes.length >= 0xb4) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const stackPointer = view.getUint32(0, true);
        const entryPoint = view.getUint32(4, true);
        if (
            stackPointer > 0x20000000 &&
            stackPointer <= 0x20008000 &&
            entryPoint >= programOffset &&
            entryPoint < programOffset + bytes.length
        ) {
            return;
        }
    }
    throw new Error("The file is not a Gamebuino META game.");
}

class GamebuinoEmulator extends HTMLElement {
    constructor() {
        super();

        this.root = this.attachShadow({ mode: "open" });

        this.root.innerHTML = `
        <style>
        </style>
        <div id="console">
            <canvas id="gbscreen" width="160" height="128"></canvas>
            <div id="labels" aria-hidden="true">${keyLabels
                .map(
                    ([key, x, y]) =>
                        `<span style="left: ${percent(x, consoleWidth)}; top: ${percent(y, consoleHeight)}">${key}</span>`
                )
                .join("")}</div>
        </div>
        `;
        this.updateStyle();

        this.canvas = this.root.getElementById("gbscreen");
        this.ctx = this.canvas.getContext("2d");
        this.imageData = this.ctx.getImageData(0, 0, 160, 128);

        this.lastTimestamp = undefined;
        this.requestId = undefined;

        this.pressedKeys = new Set();
        this.pointerPresses = {};

        this.loadId = 0;
        this._paused = false;
        this._volume = 1;
        this._muted = false;
        this.nextAudioStart = 0;

        document.addEventListener("keydown", event => {
            this.initAudio();

            // macOS doesn't send keyup for keys released while Command is held
            if (event.key === "Meta") this.pressedKeys.clear();
            if (event.ctrlKey || event.altKey || event.metaKey) return;
            if (wantsKey(event.composedPath()[0])) return;

            if (keymap.some(codes => codes.includes(event.keyCode))) {
                event.preventDefault();
                this.pressedKeys.add(event.keyCode);
            }
        });

        document.addEventListener("keyup", event => {
            this.pressedKeys.delete(event.keyCode);
        });

        // The matching keyup and pointerup go elsewhere once focus is lost
        window.addEventListener("blur", () => this.releaseButtons());
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) this.releaseButtons();
        });

        // Browsers only allow sound after a user gesture, which for touch is
        // the pointerup rather than the pointerdown
        document.addEventListener("pointerdown", () => this.initAudio());
        document.addEventListener("pointerup", event => {
            this.initAudio();
            this.handlePointerUp(event);
        });
        document.addEventListener("pointercancel", event =>
            this.handlePointerUp(event)
        );

        const controls = this.root.getElementById("console");

        controls.addEventListener("pointerdown", event =>
            this.handlePointerDown(event)
        );
        controls.addEventListener("pointermove", event =>
            this.handlePointerMove(event)
        );
    }

    get src() {
        return this.getAttribute("src");
    }

    set src(value) {
        return this.setAttribute("src", value);
    }

    get background() {
        return this.getAttribute("background");
    }

    set background(value) {
        return this.setAttribute("background", value);
    }

    get fullscreen() {
        return this.getAttribute("fullscreen");
    }

    set fullscreen(value) {
        return this.setAttribute("fullscreen", value);
    }

    isFullscreen() {
        return this.fullscreen !== null && this.fullscreen !== undefined;
    }

    static get observedAttributes() {
        return ["src", "background", "fullscreen"];
    }

    get paused() {
        return this._paused;
    }

    get volume() {
        return this._volume;
    }

    set volume(value) {
        this._volume = Math.min(1, Math.max(0, Number(value) || 0));
        this.updateGain();
    }

    get muted() {
        return this._muted;
    }

    set muted(value) {
        this._muted = Boolean(value);
        this.updateGain();
    }

    // Buttons are active low: a 0 bit means pressed
    get buttonState() {
        let state = this.gamepadState;
        keymap.forEach((codes, i) => {
            if (codes.some(code => this.pressedKeys.has(code))) state &= ~(1 << i);
        });
        for (const id in this.pointerPresses) state &= this.pointerPresses[id];
        return state;
    }

    get gamepadState() {
        let state = 0b11111111;
        if (!navigator.getGamepads) return state;
        const gamepad = Array.from(navigator.getGamepads()).find(Boolean);
        if (!gamepad) return state;

        const [x, y] = gamepad.axes;
        // Not every gamepad has all of the standard buttons
        const pressed = i => Boolean(gamepad.buttons[i] && gamepad.buttons[i].pressed);

        if (x < -.9 || pressed(14)) state &= 0b11111101;
        if (x > .9 || pressed(15)) state &= 0b11111011;
        if (y < -.9 || pressed(12)) state &= 0b11110111;
        if (y > .9 || pressed(13)) state &= 0b11111110;
        if (pressed(1) || pressed(3)) state &= 0b11011111;
        if (pressed(0) || pressed(2)) state &= 0b11101111;
        if (pressed(8)) state &= 0b10111111;
        if (pressed(9)) state &= 0b01111111;

        return state;
    }

    releaseButtons() {
        this.pressedKeys.clear();
        this.pointerPresses = {};
    }

    attributeChangedCallback(name, oldValue, newValue) {
        switch(name) {
            case "background":
            case "fullscreen":
                this.updateStyle();
                break;
            case "src":
                if (newValue !== null) this.start();
                break;
        }
    }

    updateStyle() {
        const shared = `
            #gbscreen {
                width: 320px;
                height: 256px;
                image-rendering: pixelated;
            }

            #labels {
                display: none;
            }`;
        let style;

        if (this.background === "none") {
            style = !this.isFullscreen() ? "" : `
                #console {
                    position: fixed;
                    top: 0;
                    right: 0;
                    bottom: 0;
                    left: 0;
                    background-color: black;
                }

                #gbscreen {
                    object-fit: contain;
                    height: 100%;
                    width: 100%;
                }`;
        } else {
            style = `
                :host {
                    display: inline-block;
                    width: ${consoleWidth}px;
                    max-width: 100%;
                    aspect-ratio: ${consoleWidth} / ${consoleHeight};
                }

                #console {
                    width: 100%;
                    height: 100%;
                    background-image: url('${this.background === "2" ? background2 : background1}');
                    background-size: 100% 100%;
                    position: relative;
                    image-rendering: pixelated;
                    container-type: inline-size;
                    touch-action: none;
                    user-select: none;
                    -webkit-user-select: none;
                    -webkit-touch-callout: none;
                }

                #gbscreen {
                    position: absolute;
                    top: ${percent(80, consoleHeight)};
                    left: ${percent(232, consoleWidth)};
                    width: ${percent(320, consoleWidth)};
                    height: ${percent(256, consoleHeight)};
                }

                :host([labels]) #labels {
                    display: block;
                }

                #labels span {
                    position: absolute;
                    transform: translate(-50%, -50%);
                    min-width: 1.5em;
                    box-sizing: border-box;
                    border-radius: 0.25em;
                    background: #1d1a17;
                    color: #fff;
                    font: bold 14px/1.5 system-ui, sans-serif;
                    font-size: max(9px, 2cqw);
                    text-align: center;
                    pointer-events: none;
                }`;

            if (this.isFullscreen()) {
                const ratio = consoleWidth / consoleHeight;
                style += `
                    #console {
                        position: fixed;
                        inset: 0;
                        margin: auto;
                        width: min(100vw, 100vh * ${ratio});
                        width: min(100vw, 100dvh * ${ratio});
                        height: auto;
                        aspect-ratio: ${consoleWidth} / ${consoleHeight};
                    }`;
            }
        }

        this.root.querySelector("style").textContent = shared + style;
    }

    emit(name, detail) {
        this.dispatchEvent(new CustomEvent(`gamebuino-${name}`, { detail }));
    }

    // Loads a game from an ArrayBuffer, or from src if none is given. Resolves
    // to true once it is running. If loading fails, any current game carries on.
    async start(program) {
        // Only the most recent request may replace the running game
        const loadId = ++this.loadId;
        this.emit("loading");

        try {
            const [bytes] = await Promise.all([
                program ? new Uint8Array(program) : this.download(this.src),
                loadWasmPromise
            ]);
            if (loadId !== this.loadId) return false;

            checkProgram(bytes);
            this.run(bytes);
        } catch (error) {
            if (loadId !== this.loadId) return false;
            console.error("Unable to load game", error);
            this.emit("error", { message: error.message });
            return false;
        }

        this.emit("loaded");
        return true;
    }

    async download(url) {
        let response;
        try {
            response = await fetch(url);
        } catch (error) {
            throw new Error("The game could not be downloaded. Check your connection.");
        }
        if (!response.ok) {
            throw new Error(`The game could not be downloaded (error ${response.status}).`);
        }
        return new Uint8Array(await response.arrayBuffer());
    }

    run(bytes) {
        const gamebuino = Gamebuino.new();
        gamebuino.load_program(bytes, programOffset);

        this.freeGamebuino();
        this.gamebuino = gamebuino;
        this.program = bytes;
        this.resume();
    }

    freeGamebuino() {
        if (!this.gamebuino) return;
        try {
            this.gamebuino.free();
        } catch (error) {
            // A game that crashed can't be freed
        }
        this.gamebuino = undefined;
    }

    restart() {
        if (!this.program) return;
        this.loadId++; // Drop any download in progress
        this.run(this.program);
        this.emit("loaded");
    }

    pause() {
        if (this._paused || !this.gamebuino) return;
        this._paused = true;
        cancelAnimationFrame(this.requestId);
        if (this.audioCtx) this.audioCtx.suspend();
        this.emit("pause");
    }

    resume() {
        if (!this.gamebuino) return;
        const wasPaused = this._paused;
        this._paused = false;
        this.lastTimestamp = undefined;
        cancelAnimationFrame(this.requestId);
        this.requestId = requestAnimationFrame(t => this.step(t));
        if (this.audioCtx) this.audioCtx.resume();
        if (wasPaused) this.emit("resume");
    }

    // PNG data URL of the current game screen
    screenshot() {
        return this.canvas.toDataURL();
    }

    step(timestamp) {
        const goalTicksPerSecond = 20000000;
        const maxIterations = goalTicksPerSecond / 30;
        const delta = this.lastTimestamp === undefined ? 0 : timestamp - this.lastTimestamp;
        this.lastTimestamp = timestamp;
        const iterations = Math.min((delta * goalTicksPerSecond) / 1000, maxIterations);

        try {
            this.gamebuino.run(iterations, this.buttonState);
        } catch (error) {
            console.error("Game crashed", error);
            this.freeGamebuino();
            this.emit("error", { message: "The game crashed. Restart it to try again." });
            return;
        }

        const buf8 = new Uint8ClampedArray(
            memory.buffer,
            this.gamebuino.image_pointer(),
            160 * 128 * 4
        );
        this.imageData.data.set(buf8);
        this.ctx.putImageData(this.imageData, 0, 0);

        this.handleAudio();

        this.requestId = requestAnimationFrame(t => this.step(t));
    }

    squareDist(point, x, y) {
        return (point.x - x) * (point.x - x) + (point.y - y) * (point.y - y);
    }

    handlePointerDown(event) {
        // Ignore if no console is displayed
        if (this.background === "none" || event.button !== 0) return;

        event.preventDefault();
        this.pointerPresses[event.pointerId] = this.handlePointer(event);
    }

    handlePointerMove(event) {
        if (this.pointerPresses.hasOwnProperty(event.pointerId)) {
            this.pointerPresses[event.pointerId] = this.handlePointer(event);
        }
    }

    handlePointerUp(event) {
        delete this.pointerPresses[event.pointerId];
    }

    handlePointer(event) {
        // Convert to artwork coordinates, whatever size the console is shown at
        const rect = this.root.getElementById("console").getBoundingClientRect();
        const point = {
            x: ((event.clientX - rect.left) * consoleWidth) / rect.width,
            y: ((event.clientY - rect.top) * consoleHeight) / rect.height
        };

        if (this.squareDist(point, dpadX, dpadY) < dpadDist * dpadDist) {
            var angle = Math.atan2(
                dpadY - point.y,
                point.x - dpadX
            );

            if (angle < (-7 * Math.PI) / 8) {
                return 0b11111101;
            } else if (angle < (-5 * Math.PI) / 8) {
                return 0b11111100;
            } else if (angle < (-3 * Math.PI) / 8) {
                return 0b11111110;
            } else if (angle < -Math.PI / 8) {
                return 0b11111010;
            } else if (angle < Math.PI / 8) {
                return 0b11111011;
            } else if (angle < (3 * Math.PI) / 8) {
                return 0b11110011;
            } else if (angle < (5 * Math.PI) / 8) {
                return 0b11110111;
            } else if (angle < (7 * Math.PI) / 8) {
                return 0b11110101;
            } else {
                return 0b11111101;
            }
        } else if (this.squareDist(point, aX, aY) < btnDist * btnDist) {
            return 0b11101111;
        } else if (this.squareDist(point, bX, bY) < btnDist * btnDist) {
            return 0b11011111;
        } else if (this.squareDist(point, menuX, menuY) < btnDist * btnDist) {
            return 0b10111111;
        } else if (this.squareDist(point, homeX, homeY) < btnDist * btnDist) {
            return 0b01111111;
        }

        return 0b11111111;
    }

    initAudio() {
        if (!this.gamebuino || this._paused) return;
        if (!this.audioCtx) this.createAudio();
        else if (this.audioCtx.state !== "running") this.audioCtx.resume();
    }

    createAudio() {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        if (this.audioCtx) this.audioCtx.close();

        this.audioRate = this.gamebuino.sample_rate;
        this.audioCtx = new AudioContext({ sampleRate: this.audioRate });
        this.gain = this.audioCtx.createGain();
        this.gain.connect(this.audioCtx.destination);
        this.updateGain();
        this.nextAudioStart = 0;
        this.audioCtx.resume();
    }

    updateGain() {
        if (this.gain) this.gain.gain.value = this._muted ? 0 : this._volume;
    }

    handleAudio() {
        if (!this.audioCtx) return;
        // Each game picks its own sample rate
        if (this.audioRate !== this.gamebuino.sample_rate) this.createAudio();
        // Sound queued while suspended would play late
        if (this.audioCtx.state !== "running") return;

        const frameCount = this.gamebuino.sound_samples;
        if (frameCount === 0) return;
        const raw = new Uint16Array(memory.buffer, this.gamebuino.sound_data_pointer(), frameCount);
        const audioBuffer = this.audioCtx.createBuffer(1, frameCount, this.audioCtx.sampleRate);
        const channelBuffer = audioBuffer.getChannelData(0);
        const source = this.audioCtx.createBufferSource();

        for (let i = 0; i < frameCount; i++) {
            channelBuffer[i] = raw[i] / 1024;
        }

        source.buffer = audioBuffer;
        source.connect(this.gain);
        if (this.audioCtx.currentTime > this.nextAudioStart) {
            this.nextAudioStart = this.audioCtx.currentTime;
        }
        source.start(this.nextAudioStart);
        this.nextAudioStart += audioBuffer.duration;
    }
}

customElements.define("gamebuino-emulator", GamebuinoEmulator);
