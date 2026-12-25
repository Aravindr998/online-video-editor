let playing: HTMLAudioElement | null = null

/** Plays a sound file once, reading it as it goes: a whole song decoded into memory takes over 100 MB. The one before stops. */
export async function listen(file: Blob) {
  playing?.pause()
  const audio = new Audio(URL.createObjectURL(file))
  playing = audio
  const done = () => URL.revokeObjectURL(audio.src)
  audio.onended = done
  audio.onpause = done
  await audio.play().catch((error) => { done(); if (playing === audio) throw new Error('This sound can\'t be played.', { cause: error }) })
}
