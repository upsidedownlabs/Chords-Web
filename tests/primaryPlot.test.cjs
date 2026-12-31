const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const { WebglPlot } = require('webgl-plot');

const noop = () => {};
const readLine = line => Array.from({ length: line.webglNumPoints }, (_, i) => line.getY(i));

// Drive the components' lifecycle deterministically, with actual WebGL plot
// objects and a recording graphics context in place of the browser's GPU.
function mount(name, props, imports = {}) {
    const nodes = new Map();
    const effects = [];
    const hooks = [];
    const observers = new Set();
    const frames = new Map();
    const plots = [];
    const window = new EventTarget();
    const ref = { current: null };
    let theme = 'light';
    let index = 0;
    let frame = 0;
    let width = 400;

    function element(type) {
        const children = [];
        const gl = new Proxy({
            viewport: (_x, _y, w, h) => { canvas.viewport = [w, h]; },
            getExtension: () => ({ loseContext: () => { canvas.lost = true; } }),
            getShaderParameter: () => true,
            getProgramParameter: () => true,
        }, { get: (target, key) => target[key] ?? noop });
        const canvas = {
            type, children, style: {}, width: 300, height: 150,
            get clientWidth() { return width; },
            get clientHeight() { return width / 2; },
            getContext: kind => kind === 'webgl' ? gl : new Proxy({}, { get: () => noop }),
            appendChild: child => children.push(child),
            replaceChildren: () => { children.length = 0; },
            querySelectorAll: tag => children.flatMap(child =>
                child.type === tag ? [child] : child.querySelectorAll(tag)),
        };
        return canvas;
    }

    class Plot extends WebglPlot {
        constructor(canvas) {
            super(canvas);
            this.canvas = canvas;
            plots.push(this);
        }
        update() {
            super.update();
            this.drawn = this.linesData.map(readLine);
        }
    }

    function effect(run, deps) {
        const old = hooks[index];
        const slot = index++;
        if (old && deps?.every((value, i) => Object.is(value, old.deps?.[i]))) return;
        effects.push(() => {
            old?.cleanup?.();
            hooks[slot] = { deps, run, cleanup: run() };
        });
    }

    const react = {
        forwardRef: render => render,
        useEffect: effect,
        useLayoutEffect: effect,
        useEffectEvent(fn) {
            const slot = index++;
            hooks[slot] = fn;
            return (...args) => hooks[slot](...args);
        },
        useRef: current => hooks[index++] ??= { current },
        useState(value) {
            const state = hooks[index++] ??= { value };
            return [state.value, next => { state.value = next; }];
        },
        useCallback: fn => fn,
        useImperativeHandle: (target, create) => effect(() => { target.current = create(); }),
    };
    const jsx = (type, attributes, key) => ({ type, attributes, key });
    const filename = `src/components/${name}.tsx`;
    const options = { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
    function load(path, imports) {
        const exports = {};
        const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
            fileName: path, compilerOptions: options,
        });
        new Function('exports', 'require', 'document', 'window', 'ResizeObserver',
            'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
            exports, id => imports[id] ?? require(id), { createElement: element }, window,
            class {
                constructor(callback) { this.callback = callback; }
                observe() { observers.add(this); }
                disconnect() { observers.delete(this); }
            }, callback => { frames.set(++frame, callback); return frame; }, id => frames.delete(id));
        return exports;
    }
    const Component = load(filename, {
        react,
        'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
        'next-themes': { useTheme: () => ({ resolvedTheme: theme }) },
        'webgl-plot': { ...require('webgl-plot'), WebglPlot: Plot },
        // Canvas builds plots through this helper (null without WebGL); use the fake.
        '@/lib/webgl': { createWebglPlot: canvas => new Plot(canvas) },
        './Colors': load('src/components/Colors.ts', {}),
        './plotTiming': require('./plotTiming.cjs'),
        './bandTimeline': load('src/components/bandTimeline.ts', {}),
        './displayPacer': load('src/components/displayPacer.ts', {}),
        ...imports,
    }).default;

    function attach(node) {
        if (Array.isArray(node)) return node.forEach(attach);
        const attributes = node?.attributes;
        if (!attributes) return;
        if (typeof node.type === 'function') return node.type(attributes);
        if (attributes.ref) {
            const previous = nodes.get(attributes.ref);
            if (previous?.key !== node.key || !previous) {
                nodes.set(attributes.ref, { key: node.key, element: element(node.type) });
            }
            attributes.ref.current = nodes.get(attributes.ref).element;
        }
        attach(attributes.children);
    }

    return {
        ref, plots,
        render(nextProps, nextTheme = theme) {
            theme = nextTheme;
            index = 0;
            attach(Component({ ...props, ...nextProps }, ref));
            effects.splice(0).forEach(run => run());
        },
        replayMountEffects() {
            const mounted = hooks.filter(hook => hook.run);
            mounted.forEach(hook => hook.cleanup?.());
            mounted.forEach(hook => { hook.cleanup = hook.run(); });
        },
        drawFrame(time) {
            const pending = [...frames.values()];
            frames.clear();
            pending.forEach(draw => draw(time));
        },
        resize(nextWidth, windowEvent = false) {
            width = nextWidth;
            if (windowEvent) window.dispatchEvent(new Event('resize'));
            observers.forEach(observer => observer.callback());
        },
    };
}

const canvasProps = overrides => ({
    pauseRef: { current: true }, snapShotRef: { current: Array(6).fill(false) },
    currentSnapshot: 0, selectedChannels: [1], currentSamplingRate: 4,
    timeBase: 1, Zoom: 1, isDisplay: true, ...overrides,
});

test('paired startup rows survive mount effect replay and are drawn once', () => {
    const ui = mount('Canvas', canvasProps({ accelEnabled: true, bandMotionRate: 100, currentSamplingRate: 500 }));
    ui.render();
    ui.ref.current.updateData([0, 0.25], 100);
    ui.ref.current.updateAccel([[0, 8192, 0, 0]], 100);
    ui.replayMountEffects();
    ui.ref.current.updateData([1, 0.5], 102);
    ui.ref.current.updateAccel([[1, 16384, 0, 0]], 110);
    ui.drawFrame(350);
    const [signal, motion] = ui.plots.slice(-2);
    assert.deepEqual(signal.drawn[0], [0.25, 0.5]);
    assert.deepEqual(motion.drawn[0], [0.25, 0.5]);
});

function mountDataPass(view) {
    let controls;
    const imports = Object.fromEntries(['Canvas', 'Steps', 'Navbar', 'FFT', 'ECG', 'RepForge', 'Connection']
        .map(name => [`./${name}`, props => {
            if (name === 'Connection') controls = props;
            if (props.ref) props.ref.current = view(props);
        }]));
    const ui = mount('DataPass', {}, imports);
    ui.render();
    return { ui, get controls() { return controls; } };
}

test('startup replay contains only nonempty motion batches in arrival order', () => {
    const replay = [];
    const app = mountDataPass(() => ({
        updateData: row => replay.push(row),
        updateAccel: rows => replay.push(rows),
    }));
    const c = app.controls;
    const rows = [[0, 8192, 0, 0]];
    c.accelstream([]);
    c.datastream([0, 0.5]);
    c.accelstream([]);
    c.accelstream(rows);
    c.setCurrentSamplingRate(500);
    c.Connection(true);
    app.ui.render();
    assert.deepEqual(replay, [[0, 0.5], rows]);
});

for (const name of ['FFT', 'ECG', 'RepForge']) {
    test(`${name} receives a pause interruption between paced rows across a full counter cycle`, () => {
        const events = [];
        const app = mountDataPass(({ pauseRef }) => ({
            updateData: row => events.push(pauseRef.current ? row : 'paused'),
        }));
        app.controls.setCurrentSamplingRate(500);
        app.controls[name](true);
        app.ui.render();
        const c = app.controls;
        c.datastream([255, 10]);
        c.datastream([0, 11]); // still waiting for a frame when pause is pressed
        c.onPauseChange(false);
        for (let i = 1; i <= 256; i++) c.datastream([i % 256, i]);
        c.onPauseChange(true);
        c.datastream([1, 12]);
        assert.deepEqual(events, [[255, 10], [0, 11], 'paused', [1, 12]]);
    });
}

test('paired Band rewind and resize retain each stream’s own vertex count and values', () => {
    const props = canvasProps({ accelEnabled: true, bandMotionRate: 100, currentSamplingRate: 500 });
    const ui = mount('Canvas', props);
    ui.render();
    for (let i=0;i<600;i++) ui.ref.current.updateData([i%256, i], 2*(i+1), 1, true);
    for (let i=0;i<120;i++) ui.ref.current.updateAccel([[i, i, 0, 0]], 10*(i+1));
    props.pauseRef.current = false;
    ui.render({isDisplay:false});
    ui.render({isDisplay:false, currentSnapshot:1});
    const [emg,xyz] = ui.plots;
    assert.equal(emg.drawn[0].length,500);
    assert.equal(xyz.drawn[0].length,100);
    assert.equal(emg.drawn[0][499],499);
    assert.equal(xyz.drawn[0][99],99/32768);
    const before = xyz.drawn;
    ui.resize(700,true);
    assert.deepEqual(xyz.drawn,before);
    ui.render({isDisplay:false,currentSnapshot:1}, 'dark');
    assert.deepEqual(ui.plots.at(-1).drawn,before);
});

test('Canvas redraws a paused rewind when maximize layout goes through zero size', () => {
    const props = canvasProps({ accelEnabled: true });
    const ui = mount('Canvas', props);
    ui.render();
    ui.ref.current.updateAccel([[0, 16384, 0, 0]]);
    for (let i = 0; i < 6; i++) ui.ref.current.updateData([i, i + 1]);
    props.pauseRef.current = false;
    ui.render({ currentSnapshot: 1, isDisplay: false });
    const [signal, imu] = ui.plots;
    const frame = signal.drawn;
    const motion = imu.drawn;
    assert.deepEqual(frame, [[1, 2, 3, 4]]);
    assert.equal(motion[0][0], 0.5);

    ui.resize(0, true);
    ui.resize(800);

    const [resizedSignal, resizedImu] = ui.plots.slice(-2);
    assert.deepEqual(resizedSignal.canvas.viewport, [800, 400]);
    assert.deepEqual(resizedImu.canvas.viewport, [800, 400]);
    assert.deepEqual(resizedSignal.drawn, frame);
    assert.deepEqual(resizedImu.drawn, motion);
    assert.equal(resizedSignal.surfaces.some(surface => surface.visible), false);
    assert.equal(signal.canvas.lost, undefined);
    assert.equal(imu.canvas.lost, undefined);
});

test('Canvas marks the actual sweep head at startup and wrap', () => {
    const ui = mount('Canvas', canvasProps({ currentSamplingRate: 1000, timeBase: 4 }));
    ui.render();
    const plot = ui.plots[0];
    const checkHead = (position, sample) => {
        const marker = plot.surfaces.find(surface => surface.visible);
        assert.ok(marker, `expected a visible marker at sample ${position}`);
        const xs = Array.from(marker.xy).filter((_, i) => i % 2 === 0);
        const ys = Array.from(marker.xy).filter((_, i) => i % 2 === 1);
        const x = 2 * position / 4000 - 1;
        assert.ok(Math.min(...xs) < x && Math.max(...xs) > x);
        assert.ok(Math.min(...ys) < sample && Math.max(...ys) > sample);
    };
    assert.equal(plot.surfaces.some(surface => surface.visible), false);
    ui.ref.current.updateData([0, 0.5]);
    ui.drawFrame();
    checkHead(0, 0.5);
    assert.ok(plot.drawn[0].slice(1).every(Number.isNaN));

    for (let i = 1; i <= 4000; i++) ui.ref.current.updateData([i % 256, -0.25]);
    ui.drawFrame();
    checkHead(0, -0.25);
});

test('Canvas clears an upstream-sized wrap gap in the live trace and retains the complete snapshot', () => {
    const props = canvasProps({ currentSamplingRate: 1000, timeBase: 4 });
    const ui = mount('Canvas', props);
    ui.render();
    for (let i = 0; i < 4000; i++) ui.ref.current.updateData([i % 256, i]);
    ui.ref.current.updateData([4000 % 256, 4000]);
    ui.drawFrame();
    const live = ui.plots[0].drawn[0];
    assert.equal(live[0], 4000);
    assert.ok(live.slice(1, 41).every(Number.isNaN));
    assert.equal(live[41], 41);

    props.pauseRef.current = false;
    ui.render({ currentSnapshot: 1, isDisplay: false });
    assert.deepEqual(ui.plots[0].drawn[0], Array.from({ length: 4000 }, (_, i) => i));
    assert.equal(ui.plots[0].surfaces.some(surface => surface.visible), false);
    ui.render({ currentSnapshot: 0, isDisplay: false });
    assert.deepEqual(ui.plots[0].drawn[0], live);
});
