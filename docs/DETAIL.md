# Noesia voice companion

A floating Noesia character above the DSH chat area. Native chat, composer, and voice input stay unchanged.

- **Idle by default.** Only the looping portrait is shown; no Vidu session is opened until you press Connect.
- **Manual call controls.** Connect opens a Vidu component session; Hang up closes it and returns to the portrait.
- **Voice.** Completed assistant replies are sent to DeepSeek TTS as 24 kHz PCM, pushed to Vidu for lip-sync, and heard through the Vidu RTC stream's audio.
- **Action matching.** The user transcript is sent as type 9 immediately before the reply's type 10/PCM, so the avatar can match actions such as a heart gesture. Type 15 resets the pose after speaking.
- **Video.** The Vidu stream is subscribed through the Aliyun ARTC Web SDK; a Canvas2D chroma keyer removes the green screen, with the raw RTC video as a fallback.
- **No keys in the package.** Vidu and DeepSeek keys are entered on the plugin page and stored in the current profile's patch; the published package contains blank placeholders only.
