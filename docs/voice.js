// A browser voice is optional. Never queue an utterance with an unspecified
// voice or substitute an online voice if a local one disappears.
function localVoice(synth) {
  const voices =
    synth?.getVoices().filter((v) => v.localService === true && /^en([-_]|$)/i.test(v.lang)) ?? []
  return voices.find((v) => /^en[-_]GB$/i.test(v.lang)) ?? voices[0]
}

/** One explicit audio switch per open journey. No stored choice or position. */
export function installVoice(button, feedback, currentText, signal) {
  let on = false,
    speaking,
    loading
  function cancel() {
    if (loading) feedback.textContent = ''
    loading?.abort()
    loading = undefined
    if (!speaking) return
    speaking = undefined
    window.speechSynthesis.cancel()
  }
  function set(active, message = '') {
    cancel()
    on = active
    button.setAttribute('aria-pressed', String(on))
    feedback.textContent = message
  }
  function unavailable() {
    set(false, 'No local English voice available. Check the voices installed on this device.')
  }
  function say(text) {
    if (loading || !on || signal.aborted || document.hidden || !text) return
    try {
      const synth = window.speechSynthesis
      const voice = localVoice(synth)
      if (!voice || !window.SpeechSynthesisUtterance) return unavailable()
      cancel()
      const speech = new SpeechSynthesisUtterance(text.replace(/[<>]/g, ' ').slice(0, 500))
      speech.voice = voice
      speech.lang = voice.lang
      speech.onend = () => {
        if (speaking === speech) speaking = undefined
      }
      speech.onerror = () => {
        if (speaking !== speech) return
        speaking = undefined
        set(false, 'Voice stopped. Check your device or use the written directions.')
      }
      speaking = speech
      synth.speak(speech)
    } catch {
      unavailable()
    }
  }
  set(false)
  button.addEventListener(
    'click',
    () => {
      set(!on)
      if (!on) return
      const synth = window.speechSynthesis
      if (synth?.getVoices().length === 0 && synth.addEventListener) {
        const load = (loading = new AbortController())
        feedback.textContent = 'Looking for a local voice…'
        const finish = () => {
          if (load !== loading) return
          cancel()
          feedback.textContent = ''
          say(currentText())
        }
        synth.addEventListener('voiceschanged', finish, { signal: load.signal })
        const timeout = setTimeout(finish, 2500)
        load.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
      } else say(currentText())
    },
    { signal },
  )
  signal.addEventListener('abort', () => set(false), { once: true })
  return { say, cancel, mute: () => set(false) }
}

/** Say the remaining distance in full, without reading a destination name as an arrival. */
export function spokenTurn(text, metres, final, next, stop) {
  if (metres == null) return text
  const amount = metres >= 1000 ? +(metres / 1000).toFixed(1) : Math.round(metres)
  const units = (metres >= 1000 ? ' kilometre' : ' metre') + (amount === 1 ? '' : 's')
  if (final && stop)
    return metres > 5 ? 'Stop ' + stop + ' in ' + amount + units + '.' : 'Near stop ' + stop + '.'
  if (final) return metres > 5 ? 'Destination in ' + amount + units + '.' : 'Near the destination.'
  const turn = metres > 5 ? 'In ' + amount + units + ', ' + text : text
  // Valhalla may have already spoken one or both following turns.
  if (!next) return turn
  const included = text.match(/\bthen\b/gi)?.length ?? 0
  const extra = (step) => {
    const gap = Math.round(step.metres)
    const after = gap ? 'in ' + gap + (gap === 1 ? ' metre, ' : ' metres, ') : ''
    return ' Then ' + after + step.text
  }
  return turn + (included ? '' : extra(next)) + (next.after && included < 2 ? extra(next.after) : '')
}
