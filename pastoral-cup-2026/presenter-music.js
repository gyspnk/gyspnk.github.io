'use strict';

const presenterMusicAsset = document.currentScript.dataset.audio ||
  document.getElementById('presenter-music-asset')?.textContent;

function initPresenterMusic() {
  const panel = document.getElementById('presenterMusic');
  const button = document.getElementById('musicPlay');
  const sections = document.getElementById('musicSection');
  const volume = document.getElementById('musicVolume');
  const readout = document.getElementById('musicVolumeReadout');
  const status = document.getElementById('musicStatus');
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const crossfade = .9;
  const fadeIn = Float32Array.from({length: 64}, (_, i) => Math.sin(i * Math.PI / 126));
  const fadeOut = Float32Array.from(fadeIn).reverse();
  let bytes, buffer, audio, master, playback;
  let position = 0;

  panel.hidden = false;

  function indicate(message) {
    button.textContent = playback ? 'Jeda' : 'Putar';
    status.textContent = message;
  }

  function load() {
    bytes ??= fetch(presenterMusicAsset).then(response => {
      if (!response.ok) throw new Error(`Music download failed (${response.status})`);
      return response.arrayBuffer();
    }).catch(error => {
      bytes = undefined;
      throw error;
    });
    return bytes;
  }

  function playFrom(session, offset) {
    const previous = session.current;
    const at = Math.max(audio.currentTime + .015, (previous?.fadeEnd || 0) + .005);
    const fadeEnd = at + (previous ? crossfade : .28);
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    const current = {source, gain, at, offset, fadeEnd};
    source.buffer = buffer;
    source.loop = true;
    source.connect(gain).connect(session.bus);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (session.fading !== current) return;
      session.fading = null;
      if (playback === session && session.cue !== null) {
        const cue = session.cue;
        session.cue = null;
        playFrom(session, cue);
      }
    };

    if (previous) {
      session.fading = previous;
      previous.gain.gain.setValueCurveAtTime(fadeOut, at, crossfade);
      gain.gain.setValueAtTime(0, audio.currentTime);
      gain.gain.setValueCurveAtTime(fadeIn, at, crossfade);
      previous.source.stop(fadeEnd);
    } else {
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(1, fadeEnd);
    }
    source.start(at, offset);
    session.current = current;
  }

  function pause(message = 'Dijeda') {
    const session = playback;
    if (!session) return;
    playback = null;
    if (session.current) {
      const at = audio.currentTime;
      const end = at + .18;
      const {current, fading, bus} = session;
      const voice = at >= current.at || !fading ? current : fading;
      position = (voice.offset + Math.max(0, end - voice.at)) % buffer.duration;
      bus.gain.setValueAtTime(1, at);
      bus.gain.linearRampToValueAtTime(0, end);
      const dispose = current.source.onended;
      current.source.onended = () => {
        dispose();
        bus.disconnect();
      };
      current.source.stop(end);
      fading?.source.stop(Math.min(end, current.fadeEnd));
    } else session.bus?.disconnect();
    indicate(message);
  }

  button.onclick = async () => {
    if (playback) {
      pause();
      return;
    }
    const session = {bus: null, current: null, fading: null, cue: null};
    playback = session;
    indicate('Memuat musik…');
    try {
      if (!audio) {
        audio = new AudioContextClass();
        master = audio.createGain();
        master.gain.value = Number(volume.value) / 100;
        master.connect(audio.destination);
      }
      await audio.resume();
      if (playback !== session) return;
      if (!buffer) {
        const audioBytes = await load();
        if (playback !== session) return;
        try {
          buffer = await audio.decodeAudioData(audioBytes.slice(0));
          bytes = undefined;
        } catch (error) {
          bytes = undefined;
          throw error;
        }
      }
      if (playback !== session) return;
      session.bus = audio.createGain();
      session.bus.connect(master);
      playFrom(session, position);
      indicate('Sedang diputar');
    } catch {
      if (playback === session) pause('Musik gagal dimuat. Tekan Putar untuk mencoba lagi.');
    }
  };

  sections.onchange = () => {
    if (!sections.value) return;
    const cue = Number(sections.value);
    sections.value = '';
    if (!playback?.current) position = cue;
    else if (playback.fading) playback.cue = cue;
    else playFrom(playback, cue);
  };

  volume.oninput = () => {
    readout.textContent = volume.value + '%';
    if (master) master.gain.setTargetAtTime(Number(volume.value) / 100, audio.currentTime, .06);
  };

  if (!AudioContextClass || !presenterMusicAsset) {
    button.disabled = sections.disabled = volume.disabled = true;
    indicate('Pemutar musik tidak tersedia di browser ini.');
  }

  function prepare() {
    if (!button.disabled && !buffer) void load().catch(() => {});
  }
  return {pause, prepare};
}
