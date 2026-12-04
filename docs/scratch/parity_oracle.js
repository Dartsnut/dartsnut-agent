/* Browser entry point for parity.py, loaded with the pinned Scratch web bundles. */
async function replay(project, {ticks, seed, inputs}) {
  const vm = new window['scratch-vm']();
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const renderer = new ScratchRender(canvas);
  renderer.resize(480, 360);
  renderer.setBackgroundColor(0, 0, 0);
  vm.attachRenderer(renderer);
  vm.attachStorage(new ScratchStorage());
  // The committed Scratch 3 bitmaps are already at resolution 2.
  vm.attachV2BitmapAdapter({resize() { throw new Error('Unexpected legacy bitmap'); }});

  let tick = 0;
  let soundId = 0;
  const playing = new Map();
  let soundStarts = [];
  vm.attachAudioEngine({
    // The VM owns sound block execution. Drive completion from archived durations
    // so playback callbacks never depend on a wall-clock audio device.
    async decodeSoundPlayer(sound) {
      return {id: soundId++, name: sound.name, buffer: {sampleRate: sound.rate, length: sound.sampleCount}};
    },
    createBank() {
      const sounds = new Map();
      function stop(target, id) {
        const key = `${target.id}:${id}`;
        playing.get(key)?.done();
        playing.delete(key);
      }
      return {
        addSoundPlayer({id, name, buffer}) {
          sounds.set(id, {name, duration: buffer.length / buffer.sampleRate});
        },
        playSound(target, id) {
          stop(target, id);
          const {name, duration} = sounds.get(id);
          soundStarts.push([target.getName(), name]);
          return new Promise(done => {
            playing.set(`${target.id}:${id}`, {done, end: tick + duration * 30});
          });
        },
        stop,
        stopAllSounds(target) {
          for (const id of sounds.keys()) stop(target, id);
        },
        setEffects() {},
        dispose() {},
      };
    },
  });
  await vm.loadProject(project);
  for (const target of vm.runtime.targets) {
    for (const asset of [...target.sprite.costumes, ...target.sprite.sounds]) {
      if (asset.broken) throw new Error(`Scratch could not load ${asset.name}`);
    }
  }

  const runtime = vm.runtime;
  runtime.currentStepTime = 1000 / 30;
  const stepClock = () => tick * runtime.currentStepTime;
  runtime.updateCurrentMSecs = () => { runtime.currentMSecs = stepClock(); };
  runtime.updateCurrentMSecs();
  let randomState = seed;
  const random = () => {
    randomState = randomState * 16807 % 2147483647;
    return (randomState - 1) / 2147483646;
  };
  const primitives = runtime._primitives;
  const pick = primitives.operator_random;
  primitives.operator_random = (...args) => {
    const previous = Math.random;
    Math.random = random;
    try { return pick(...args); } finally { Math.random = previous; }
  };
  const glide = primitives.motion_glidesecstoxy;
  primitives.motion_glidesecstoxy = (...args) => {
    const previous = Date.now;
    Date.now = stepClock;
    try { return glide(...args); } finally { Date.now = previous; }
  };

  const output = document.createElement('canvas');
  output.width = 128;
  output.height = 96;
  const context = output.getContext('2d');
  context.imageSmoothingEnabled = false;
  const rows = [];
  vm.greenFlag();
  for (tick = 1; tick <= ticks; tick++) {
    for (const [key, voice] of playing) {
      if (voice.end <= tick) {
        playing.delete(key);
        voice.done();
      }
    }
    await Promise.resolve();
    const input = inputs[tick] ?? {x: 0, y: 0, down: false};
    vm.postIOData('mouse', {
      x: 240 + input.x, y: 180 - input.y, isDown: input.down,
      canvasWidth: 480, canvasHeight: 360,
    });
    runtime._step();
    context.drawImage(canvas, 0, 0, 128, 96);
    rows.push({
      targets: runtime.targets.slice().sort((a, b) => a.getLayerOrder() - b.getLayerOrder()).map(target => ({
        name: target.getName(), clone: !target.isOriginal, x: target.x, y: target.y,
        direction: target.direction, size: target.size, visible: target.visible,
        costume: target.currentCostume, effects: target.effects,
        variables: Object.fromEntries(Object.entries(target.variables)
          .filter(([, variable]) => variable.type !== 'broadcast_msg')
          .map(([id, variable]) => [id, structuredClone(variable.value)])),
      })),
      soundStarts,
      pixels: output.toDataURL().split(',')[1],
    });
    soundStarts = [];
  }
  renderer._gl.getExtension('WEBGL_lose_context')?.loseContext();
  canvas.remove();
  return rows;
}

(async () => {
  try {
    const config = await (await fetch('config.json')).json();
    const results = [];
    for (const item of config.projects) {
      const project = await (await fetch(item.path)).arrayBuffer();
      results.push([await replay(project, item), await replay(project, item)]);
    }
    await fetch('result', {method: 'POST', body: JSON.stringify({results})});
  } catch (error) {
    await fetch('result', {method: 'POST', body: JSON.stringify({error: error.stack ?? String(error)})});
  }
})();
