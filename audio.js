let context;
let availableAt = 0;

export async function unlockAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return false;
  try {
    context ??= new Audio();
    if (context.state === "running") return false;
    await context.resume();
    return context.state === "running";
  } catch {
    return false;
  }
}

function play(frequencies, duration, gap = 0, volume = 0.25, type = "sine") {
  if (context?.state !== "running" || document.hidden) return false;
  const start = Math.max(context.currentTime, availableAt);
  try {
    frequencies.forEach((frequency, index) => {
      const time = start + index * (duration + gap);
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = type;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(volume, time + 0.012);
      gain.gain.linearRampToValueAtTime(0, time + duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
      oscillator.start(time);
      oscillator.stop(time + duration);
    });
    availableAt = start + frequencies.length * duration + (frequencies.length - 1) * gap + 0.06;
    return true;
  } catch {
    return false;
  }
}

export const playApproach = () => play([740, 740], 0.14, 0.07, 0.55, "triangle");
export const playConfirmation = () => play([880, 1175], 0.11, 0.045);
