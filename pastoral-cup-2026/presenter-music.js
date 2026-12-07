'use strict';

const presenterMusicTracks = [
  {
    title: 'Sambut Pagi', bpm: 84, beats: 3,
    chords: 'D G Bm A D/F# G Em A Bm G D/F# A G Em A D',
    arpeggio: [[0, 0], [.5, 1], [1, 2], [1.5, 1], [2, 3], [2.5, 2]],
    melody: [[1.5, 2], [2.5, 1]], bass: [[0, 0]], voice: 'felt'
  },
  {
    title: 'Langkah Bersama', bpm: 92, beats: 4,
    chords: 'D Bm G A D/F# Bm Em A G D/F# Em A Bm G A D',
    arpeggio: [[0, 0], [.75, 2], [1.5, 1], [2.5, 3], [3.25, 2]],
    melody: [[1.5, 2], [2.5, 3]], bass: [[0, 0], [2.5, 7]], voice: 'electric'
  },
  {
    title: 'Sukacita Kecil', bpm: 102, beats: 4,
    chords: 'G D A Bm G D Em A Bm A G D/F# Em G A D',
    arpeggio: [[0, 1], [.5, 2], [1.25, 3], [2, 0], [2.75, 2], [3.5, 1]],
    melody: [[.5, 0], [1.5, 1], [2.75, 2]], bass: [[0, 0], [2, 0]], voice: 'mallet'
  }
];

// Bass note followed by a compact keyboard voicing. Shared tonality keeps fades consonant.
const presenterMusicChords = {
  D: [50, 62, 66, 69, 76], 'D/F#': [54, 62, 66, 69, 74],
  G: [43, 62, 67, 71, 74], Bm: [47, 62, 66, 71, 73],
  A: [45, 61, 64, 69, 71], Em: [52, 59, 64, 67, 74]
};

async function renderPresenterTrack(track) {
  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const rate = 24000, beatFrames = Math.round(rate * 60 / track.bpm);
  const beat = beatFrames / rate;
  const chords = track.chords.split(' ');
  const leadIn = track.beats * 2 * beatFrames;
  const loopFrames = track.beats * chords.length * beatFrames;
  const audio = new OfflineContext(2, leadIn + loopFrames, rate);
  const mix = audio.createGain();
  mix.gain.value = .82;
  mix.connect(audio.destination);
  const echo = audio.createDelay();
  echo.delayTime.value = .28;
  const echoLevel = audio.createGain();
  echoLevel.gain.value = .13;
  echo.connect(echoLevel).connect(mix);

  const timbres = {
    felt: [1, .28, .11, .048], electric: [1, .12, .27, .046, .045],
    mallet: [1, .1, .045, .08, .11], pad: [1, .19, .06, .018], bass: [1, .11, .04]
  };
  const waves = Object.fromEntries(Object.entries(timbres).map(([name, harmonics]) => [name,
    audio.createPeriodicWave(new Float32Array(harmonics.length + 1), Float32Array.from([0, ...harmonics]))
  ]));
  const voice = (midi, start, held, timbre, level, pan) => {
    const oscillator = audio.createOscillator();
    oscillator.setPeriodicWave(waves[timbre]);
    oscillator.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    const envelope = audio.createGain();
    const pad = timbre === 'pad', bass = timbre === 'bass';
    const attack = pad ? .35 : bass ? .025 : .014;
    const finish = start + held + (pad ? .8 : bass ? .23 : .47);
    envelope.gain.setValueAtTime(.00005, start);
    envelope.gain.exponentialRampToValueAtTime(level, start + attack);
    envelope.gain.exponentialRampToValueAtTime(level * (pad ? .8 : .38), start + held);
    envelope.gain.exponentialRampToValueAtTime(.00005, finish);
    oscillator.connect(envelope);
    if (typeof audio.createStereoPanner === 'function') {
      const stereo = audio.createStereoPanner();
      stereo.pan.value = pan;
      envelope.connect(stereo).connect(mix);
      if (!pad && !bass) stereo.connect(echo);
    } else {
      envelope.connect(mix);
      if (!pad && !bass) envelope.connect(echo);
    }
    oscillator.start(start);
    oscillator.stop(finish);
  };

  // Render the last two bars before the loop to retain the previous notes and their tails.
  for (let bar = -2; bar < chords.length; bar++) {
    const index = (bar + chords.length) % chords.length;
    const [root, ...notes] = presenterMusicChords[chords[index]];
    const start = (bar + 2) * track.beats * beat;
    for (const [i, note] of notes.slice(0, 3).entries()) {
      voice(note - (i === 2 ? 12 : 0), start, track.beats * beat * .9, 'pad', .033, (i - 1) * .46);
    }
    for (const [offset, interval] of track.bass) {
      voice(root + interval - 12, start + offset * beat, beat * 1.13, 'bass', offset ? .078 : .115, 0);
    }
    for (const [i, [offset, degree]] of track.arpeggio.entries()) {
      const pitch = notes[(degree + (index % 4 === 2 ? 1 : 0)) % notes.length];
      voice(pitch, start + offset * beat, beat * (i % 2 === 0 ? .64 : .42), track.voice,
        i === 0 ? .165 : i % 2 === 0 ? .13 : .098, i % 2 === 0 ? -.23 : .27);
    }
    if (index % 4 === 1 || index % 4 === 3) {
      for (const [offset, degree] of track.melody) {
        voice(notes[degree] + 12, start + offset * beat, beat * .52, 'felt', .051, .18);
      }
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
  return {pause};
}
