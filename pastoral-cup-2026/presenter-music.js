'use strict';

const presenterMusicTracks = [
  {
    title: 'Jalan Bersama · Acoustic pop', bpm: 98, swing: .035, groove: 'acoustic',
    chords: 'D G Bm7 A D G Em7 A Bm7 G D A Em7 G D A D G Bm7 G Em7 A G D',
    motif: [[1.52, 74], [2.28, 76], [3, 78], [5.5, 76], [6.06, 74], [7.35, 71]]
  },
  {
    title: 'Ruang Sukacita · Bossa ringan', bpm: 106, swing: .075, groove: 'bossa',
    chords: 'Dmaj7 Bm7 Em7 A7 F#m7 Bm7 Gmaj7 A7 Gmaj7 F#m7 Em7 A7 Bm7 E7 Em7 A7 Dmaj7 F#m7 Gmaj7 Bm7 Em7 A7 Gmaj7 Dmaj7',
    motif: [[.75, 76], [1.45, 78], [2.65, 81], [3.04, 78], [4.81, 76], [6.09, 74], [7, 73]]
  },
  {
    title: 'Hari yang Baik · Soul ceria', bpm: 110, swing: .12, groove: 'soul',
    chords: 'D Bm7 G A7 D G Bm7 A7 Gmaj7 A F#m7 Bm7 Em7 G E7 A7 D G Bm7 A7 G D Em7 D',
    motif: [[.14, 74], [.8, 78], [1.55, 81], [2.76, 83], [4.53, 81], [5.2, 78], [6.4, 76], [7.3, 74]]
  }
];

// Root and inversions keep bass, guitar and keys in separate registers.
const presenterMusicChords = {
  D: [38, 54, 57, 62, 64], Dmaj7: [38, 54, 57, 61, 64],
  G: [43, 55, 59, 62, 69], Gmaj7: [43, 55, 59, 62, 66],
  A: [45, 52, 57, 61, 64], A7: [45, 55, 57, 61, 64],
  Bm7: [47, 54, 57, 59, 62], Em7: [40, 52, 55, 59, 62],
  'F#m7': [42, 54, 57, 61, 64], E7: [40, 52, 56, 59, 62]
};
const presenterMusicSamples = new Map();

function musicRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function musicInstrument(audio, kind, note, take) {
  const rate = audio.sampleRate;
  const drums = {kick: .37, cajon: .24, brush: .105, rim: .125};
  const duration = drums[kind] ?? (kind === 'bass' ? .95 : kind === 'guitar' ? 1.45 : 1.9);
  const buffer = audio.createBuffer(1, Math.ceil(rate * duration), rate);
  const pcm = buffer.getChannelData(0);
  const rand = musicRandom(21089 + note * 97 + take * 513);
  const pitch = 440 * 2 ** ((note - 69) / 12);
  const pluck = .15 + .018 * take;
  const damp = kind === 'keys' ? 2.9 : kind === 'bass' ? 4.1 : 3.7;
  const partials = Array.from({length: kind === 'bass' ? 6 : 11}, (_, index) => {
    const k = index + 1;
    const volume = kind === 'guitar' ? Math.sin(Math.PI * k * pluck) / (k ** 1.27)
      : Math.exp(-.28 * index) * (kind === 'bass' ? .86 : .68);
    return {
      volume, position: rand() * .16,
      step: 2 * Math.PI * pitch * k * (1 + .00019 * k * k) / rate,
      decay: Math.exp(-(damp + k ** 1.2 * (kind === 'keys' ? 1.13 : 1.8)) / rate)
    };
  });
  let smoothedNoise = 0, lowNoise = 0, kickPhase = 0;
  for (let i = 0; i < pcm.length; i++) {
    const time = i / rate;
    const noise = rand() * 2 - 1;
    smoothedNoise += (noise - smoothedNoise) * .39;
    lowNoise += (smoothedNoise - lowNoise) * .11;
    const air = smoothedNoise - lowNoise;
    const attack = Math.min(1, time / .003) * Math.min(1, (duration - time) / .026);
    let value;
    if (kind === 'kick') {
      kickPhase += 2 * Math.PI * (48 + 93 * Math.exp(-time * 45)) / rate;
      value = .73 * Math.sin(kickPhase) * Math.exp(-time * 15) + air * .18 * Math.exp(-time * 51);
    } else if (kind === 'cajon' || kind === 'rim') {
      const ring = kind === 'rim' ? 1080 : 176;
      value = (air * .64 + .25 * Math.sin(time * ring * Math.PI * 2)) * Math.exp(-time * (kind === 'rim' ? 69 : 26));
    } else if (kind === 'brush') {
      value = air * Math.exp(-time * 49) * Math.min(1, time / .011) * (.76 + .24 * Math.sin(time * 365));
    } else {
      let strings = 0;
      for (const partial of partials) {
        strings += partial.volume * (Math.sin(partial.position) + (kind === 'keys' ? .31 * Math.sin(partial.position * 1.00175 + .32) : 0));
        partial.position += partial.step;
        partial.volume *= partial.decay;
      }
      const body = kind === 'bass' ? 99 : kind === 'guitar' ? 191 : 268;
      value = (.58 * strings + .15 * Math.sin(time * body * 2 * Math.PI) * Math.exp(-time * 36)) + air * .14 * Math.exp(-time * 67);
    }
    pcm[i] = value * attack;
  }
  return buffer;
}

async function renderPresenterTrack(track) {
  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const rate = 24000, beatFrames = Math.round(rate * 60 / track.bpm), beat = beatFrames / rate;
  const chords = track.chords.split(' ');
  const leadIn = 8 * beatFrames, loopFrames = chords.length * 4 * beatFrames;
  const audio = new OfflineContext(2, leadIn + loopFrames, rate);
  const sum = audio.createGain();
  const compressor = audio.createDynamicsCompressor();
  compressor.threshold.value = -15;
  compressor.knee.value = 14;
  compressor.ratio.value = 2.2;
  compressor.attack.value = .012;
  compressor.release.value = .24;
  const stage = audio.createGain();
  stage.gain.value = .96;
  sum.connect(compressor).connect(stage).connect(audio.destination);

  const room = audio.createGain();
  for (const [delay, level, pan] of [[.065, .09, -.68], [.101, .075, .61], [.157, .06, -.45], [.231, .037, .47]]) {
    const echo = audio.createDelay();
    echo.delayTime.value = delay;
    const quiet = audio.createGain();
    quiet.gain.value = level;
    if (typeof audio.createStereoPanner === 'function') {
      const stereo = audio.createStereoPanner();
      stereo.pan.value = pan;
      room.connect(echo).connect(stereo).connect(quiet).connect(sum);
    } else room.connect(echo).connect(quiet).connect(sum);
  }

  for (let bar = -2; bar < chords.length; bar++) {
    const index = (bar + chords.length) % chords.length;
    const part = Math.floor(index / 8);
    const rand = musicRandom(41201 + track.bpm * 17 + index * 571);
    const start = (bar + 2) * 4 * beat;
    const [root, ...notes] = presenterMusicChords[chords[index]];
    const bossa = track.groove === 'bossa', soul = track.groove === 'soul';
    const pickup = index % 4 === 3;
    const hit = (kind, note, time, level, pan, hold = .55) => {
      const take = Math.floor(rand() * 3);
      const key = `${kind}:${note}:${take}`;
      if (!presenterMusicSamples.has(key)) presenterMusicSamples.set(key, musicInstrument(audio, kind, note, take));
      const voice = audio.createBufferSource();
      voice.buffer = presenterMusicSamples.get(key);
      voice.playbackRate.value = .996 + .008 * rand();
      const when = Math.max(start, start + (time + ((Math.round(time * 2) & 1) ? track.swing : 0)) * beat + (rand() - .5) * .013);
      const gain = audio.createGain();
      const intensity = level * (.86 + .24 * rand());
      gain.gain.setValueAtTime(intensity, when);
      gain.gain.setTargetAtTime(.0001, when + hold, .056);
      if (typeof audio.createStereoPanner === 'function') {
        const stereo = audio.createStereoPanner();
        stereo.pan.value = pan;
        voice.connect(gain).connect(stereo).connect(sum);
        if (kind !== 'bass' && kind !== 'kick') stereo.connect(room);
      } else {
        voice.connect(gain).connect(sum);
        if (kind !== 'bass' && kind !== 'kick') gain.connect(room);
      }
      voice.start(when);
    };
    const bassPattern = bossa ? [[0, 0], [1.55, 7], [2.55, 0], [3.47, 7]]
      : soul ? [[0, 0], [1.45, 0], [2.04, 7], [3.24, 0]] : [[0, 0], [2, 0], [3.52, 7]];
    for (const [at, interval] of bassPattern) hit('bass', root + interval, at, at === 0 ? .30 : .20, 0, beat * .67);

    const strokes = bossa ? [0, .76, 1.52, 2.52, 3.25] : soul ? [.52, 1.5, 2.53, 3.51] : [0, 1, 1.51, 2.52, 3.02, 3.55];
    for (const [i, at] of strokes.entries()) {
      if (part === 0 && i % 3 === 2 || part === 2 && i === 1) continue;
      if (!bossa && !soul && part !== 1 && i % 2 !== 0) {
        hit('guitar', notes[(i + index) % notes.length] + 12, at, .15, -.33);
        continue;
      }
      const stack = i % 2 ? notes.slice().reverse() : notes;
      for (const [string, note] of stack.entries()) {
        hit('guitar', note, at + string * .024, bossa ? .103 : .092, -.36, bossa ? .24 : .33);
      }
    }
    if (part !== 0 || index % 2 === 0) {
      const keysAt = soul ? [.79, 2.18, 3.24] : [1, 2.74];
      for (const at of keysAt) {
        notes.slice(1).forEach((note, i) => hit('keys', note + (i === 2 ? 12 : 0), at + i * .027, soul ? .096 : .069, .38, beat * .75));
      }
    }
    if (index % 8 === 2 || index % 8 === 3 || part === 1 && (index % 8 === 4 || index % 8 === 5)) {
      const half = index % 2;
      for (const [at, pitch] of track.motif) {
        if (Math.floor(at / 4) === half) hit('keys', pitch - (part === 1 && index % 8 > 3 ? 5 : 0), at % 4, .119, .32, beat * .67);
      }
    }

    const kicks = bossa ? [0, 1.56, 2.5] : soul ? [0, 1.5, 2.48, 3.52] : [0, 2, 2.71];
    for (const at of kicks) hit('kick', 36, at, at === 0 ? .39 : .23, 0, .18);
    for (const at of bossa ? [1, 1.78, 2.94, 3.52] : [1, 3]) hit(bossa ? 'rim' : 'cajon', 45, at, bossa ? .19 : .30, .16, .17);
    for (let i = 0; i < 8; i++) {
      if (part === 0 && i % 2 === 0 && !bossa) continue;
      hit('brush', 60, i * .5, i % 2 ? .172 : .079, -.46, .08);
    }
    if (pickup && index !== chords.length - 1) {
      hit('rim', 53, 3.24, .15, .26, .12);
      hit('cajon', 47, 3.63, .2, .15, .13);
    }
  }

  return {buffer: await audio.startRendering(), offset: leadIn / rate, duration: loopFrames / rate};
}

function initPresenterMusic() {
  const panel = document.getElementById('presenterMusic');
  const button = document.getElementById('musicPlay');
  const select = document.getElementById('musicTrack');
  const volume = document.getElementById('musicVolume');
  const readout = document.getElementById('musicVolumeReadout');
  const status = document.getElementById('musicStatus');
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const tracks = new Map();
  const fadeSeconds = 1.65;
  const fade = Array.from({length: 2}, (_, side) => Float32Array.from({length: 64}, (_, i) => {
    const p = i / 63 * Math.PI / 2;
    return side ? Math.sin(p) : Math.cos(p);
  }));
  let audio, master, bus, current, outgoing, resumeAt;
  let playing = false, revision = 0, warmed = false;

  panel.hidden = false;
  presenterMusicTracks.forEach(({title}, index) => select.add(new Option(title, String(index))));

  function indicate(text) {
    button.textContent = playing ? 'Jeda' : 'Putar';
    status.textContent = text;
  }

  function load(index) {
    if (!tracks.has(index)) {
      const render = renderPresenterTrack(presenterMusicTracks[index]).catch(error => {
        tracks.delete(index);
        throw error;
      });
      tracks.set(index, render);
    }
    return tracks.get(index);
  }

  async function syncTrack() {
    const token = ++revision;
    const index = Number(select.value);
    if (!playing) return;
    if (current?.index === index) {
      indicate('Sedang diputar');
      return;
    }
    indicate(current ? 'Menyiapkan lagu berikutnya…' : 'Menyiapkan musik…');
    try {
      const {buffer, offset, duration} = await load(index);
      if (token !== revision || !playing || outgoing) return;
      const at = Math.max(audio.currentTime + .03, (current?.settledAt || 0) + .005);
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.loopStart = offset;
      source.loopEnd = offset + duration;
      const gain = audio.createGain();
      source.connect(gain).connect(bus);
      const position = resumeAt?.index === index && !current ? resumeAt.position : 0;
      const settledAt = at + (current ? fadeSeconds : .28);
      if (current) {
        const previous = current;
        outgoing = previous;
        previous.gain.gain.setValueCurveAtTime(fade[0], at, fadeSeconds);
        gain.gain.setValueCurveAtTime(fade[1], at, fadeSeconds);
        previous.source.onended = () => {
          previous.source.disconnect();
          previous.gain.disconnect();
          if (outgoing !== previous) return;
          outgoing = null;
          if (Number(select.value) !== current?.index) void syncTrack();
          else indicate('Sedang diputar');
        };
        previous.source.stop(settledAt);
      } else {
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(1, settledAt);
      }
      source.start(at, offset + position);
      current = {index, source, gain, at, position, duration, settledAt};
      resumeAt = null;
      indicate(outgoing ? 'Beralih lagu…' : 'Sedang diputar');
      if (!warmed) {
        warmed = true;
        void Promise.allSettled(presenterMusicTracks.map((_, i) => load(i)));
      }
    } catch {
      if (token !== revision) return;
      if (current) {
        select.value = String(current.index);
        indicate('Lagu berikutnya gagal dimuat.');
      } else pause('Musik gagal dimuat. Tekan Putar untuk mencoba lagi.');
    }
  }

  function pause(message = 'Dijeda') {
    if (!playing) return;
    playing = false;
    revision++;
    if (current) {
      const end = audio.currentTime + .18;
      const oldBus = bus;
      oldBus.gain.setValueAtTime(1, audio.currentTime);
      oldBus.gain.linearRampToValueAtTime(0, end);
      resumeAt = {index: current.index, position: (current.position + Math.max(0, end - current.at)) % current.duration};
      const voices = outgoing ? [current, outgoing] : [current];
      for (const voice of voices) {
        voice.source.onended = () => {
          voice.source.disconnect();
          voice.gain.disconnect();
          if (voice === voices[0]) oldBus.disconnect();
        };
        voice.source.stop(end);
      }
    } else if (bus) bus.disconnect();
    bus = current = outgoing = null;
    indicate(message);
  }

  button.onclick = async () => {
    if (playing) {
      pause();
      return;
    }
    playing = true;
    indicate('Menyiapkan musik…');
    const token = ++revision;
    try {
      if (!audio) {
        audio = new AudioContextClass();
        master = audio.createGain();
        master.gain.value = Number(volume.value) / 100;
        master.connect(audio.destination);
      }
      await audio.resume();
      if (token !== revision || !playing) return;
      bus = audio.createGain();
      bus.connect(master);
      void syncTrack();
    } catch {
      if (token === revision) pause('Audio gagal dimulai. Tekan Putar untuk mencoba lagi.');
    }
  };
  select.onchange = () => {
    if (!playing) resumeAt = null;
    else if (bus) void syncTrack();
  };
  volume.oninput = () => {
    readout.textContent = volume.value + '%';
    if (master) master.gain.setTargetAtTime(Number(volume.value) / 100, audio.currentTime, .06);
  };
  if (!AudioContextClass || !(window.OfflineAudioContext || window.webkitOfflineAudioContext)) {
    button.disabled = select.disabled = volume.disabled = true;
    indicate('Pemutar musik tidak tersedia di browser ini.');
  }
  function prepare() {
    if (button.disabled) return;
    window.setTimeout(() => { void load(Number(select.value)).catch(() => {}); }, 0);
  }
  return {pause, prepare};
}
