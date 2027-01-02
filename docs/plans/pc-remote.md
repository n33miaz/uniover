# Using the PC from the phone: study and ranked improvements

State of the code and of the sources on 27 December 2026. Rows 1, 2 and 3 are built; the rest is not. Each row of the
table can be built alone, in the order given. The [ADRs](../../adr/README.md) win over this document if the two differ.

Safe means, for every row: no new open port, no weaker sign-in, pairing or encryption, no data sent to a third party,
nothing paid, and nothing that acts on a device without its owner asking.

## Today

1. The phone opens a direct WebRTC channel (`apps/web/src/app/core/direct/direct-channel.ts`) and, on top of it, a second
   connection for the picture. Local and optional VPN addresses are supported; hosted TURN for access from any network is
   the target decision ([ADR 0060](../../adr/0060-pc-access-from-any-network.md)).
2. The picture is a series of whole JPEG images, quality 60, up to 1280 px wide, at most 6 per second, over one ordered
   and reliable data channel (`screen-viewer.ts`, `pc_screen_frame.py`). The contract already allows 1920 px and 10 per second.
3. The phone asks for one image at a time and asks again after drawing it. An unchanged screen answers with a short text.
4. The PC captures with GDI (`ImageGrab` in `pc_screen_capture.py`), reduces, compares a CRC of the whole image, compresses.
5. From a 300 ms round trip on, the phone asks once per second. Size and quality do not change with the link.
6. A drop keeps the last image, and the session moves to the next channel (`screen-page-reconnect.ts`, `direct-screen-sign.ts`).
7. A silent link is given up after two checks above 4.5 s of silence (`direct-channel-clock.ts`).
8. Touch, touchpad, keys, live typing and text up to 5,000 characters go to the PC; files have their own resumable channel.
9. Each monitor is shown alone, by its dot. Volume and media keys exist; the sound of the PC does not reach the phone.
10. The PC is turned on by the phone app or by another PC, and turned off, suspended or scheduled from the power page.

## What was measured

Linux, 4 processors, Python 3.14, the locked Pillow 13.0.0 and aiortc 1.17.2. The test image is a synthetic 2560x1440
desktop: a code editor, small text and a gradient. Capture, processor and battery on a real PC and phone were not measured.

| Image | Size | Compression time |
|---|---|---|
| Today: 1280 px, quality 60 | 93 kB | 1.9 ms, after 12 ms to reduce it |
| 960 px, quality 60 | 51 kB | not timed |
| 1280 px, quality 45 | 79 kB | not timed |
| 1920 px, quality 60 | 207 kB | 6.9 ms |
| 2560 px, quality 60 | 343 kB | 7.9 ms |
| A quarter of the screen (1280x720) at its real pixels | 114 kB | 2.0 ms |
| Only the 128 px block changed by a short edit in one line | 3.7 kB | 0.1 ms |
| Only the two 64 px blocks changed by the same edit | 1.7 kB | 0.1 ms |

Time to deliver one image through the agent's own library, on the loopback with delay and loss added in user space
(40 images each, median and 95th percentile). It does not limit bandwidth, so a real narrow link is slower.

| Round trip | Loss | 8 kB | 93 kB | 150 kB | 300 kB |
|---|---|---|---|---|---|
| 4 ms | 0% | 8 / 9 ms | - | 27 / 30 ms | 46 / 48 ms |
| 4 ms | 1% | 8 / 13 ms | - | 70 / 115 ms | 138 / 183 ms |
| 40 ms | 0% | 63 / 63 ms | - | 155 / 158 ms | 248 / 253 ms |
| 40 ms | 1% | 62 / 104 ms | 315 / 481 ms | 509 / 740 ms | 957 / 1832 ms |
| 80 ms | 1% | 122 / 205 ms (1205 in another run) | 615 / 861 ms | 944 / 1433 ms | over the 60 s of the test |

The [daily drill](../../.github/workflows/pc-screen-drill.yml) of the same day took 8.4 s from a cut link to a new picture,
and 0.2 s to renew a live one. So size on a link with loss, and the time to notice a dead link, cost the most.

## What the sources say

Fixed commits, opened on the date above. Vendor articles that could not be opened are not used, so Parsec is left out.

- **Changing the bit rate.** RustDesk measures the delay of the queue in front of the picture, not only of the path. It
  lowers the bit rate first and the frame rate later, asks for confirmation before reducing, and treats 150 ms of extra
  delay as the limit of a good network ([video_qos.rs][rd-qos]).
- **Static screen.** Sunshine sends fewer images when nothing changes, down to a configurable minimum
  ([configuration, `minimum_fps_target`][sun]). TurboVNC sends a clean copy of the areas compressed as JPEG once the
  screen has been still for a while ([Xvnc manual, `-alr`][tvnc]).
- **Capture.** Desktop Duplication returns the rectangles that changed and those that moved, so a remote client can
  receive only them ([Microsoft][ddup]). It must be opened again after some desktop changes ([Microsoft][acquire]).
  Sunshine calls it well supported on Windows and marks the newer Windows.Graphics.Capture as beta ([configuration, `capture`][sun]).
  RustDesk falls back to GDI when it fails ([video_service.rs][rd-video]).
- **Frame pacing.** Moonlight limits the frames waiting to be drawn to three ([pacer.cpp][ml-pacer]). Here the limit is one.
- **Bad link.** Moonlight tells the person that the connection is slow and suggests a lower bit rate ([session.cpp][ml-session]).
- **Hardware video.** The Windows H.264 encoder has a low latency mode, and a certified hardware encoder is generally used
  when there is one ([Microsoft][mf]). Browsers decode it with `VideoDecoder`: Chrome 94, Safari 16.4 ([compatibility data][bcd-vd]);
  `optimizeForLatency` is a hint to output frames sooner ([WebCodecs][wc]).
- **Sound.** WASAPI loopback captures what the PC plays with no extra driver ([Microsoft][loop]). RustDesk sends it as
  Opus and stops sending after a period of silence ([audio_service.rs][rd-audio]).
- **Clipboard.** RustDesk carries images as well as text, with a limit on the size ([clipboard.rs][rd-clip]).
- **Sleep.** RustDesk can keep the PC awake during a session ([connection.rs][rd-conn]). In Windows this is a request that
  ends with the thread or when withdrawn ([Microsoft][awake]).
- **Network change.** Chrome and the Android web view report it (`change` of `NetworkInformation`); Safari does not
  ([compatibility data][bcd-net]).
- **Statistics.** `currentRoundTripTime` is in the browser statistics; `availableOutgoingBitrate` is optional ([MDN][stats]).

## Improvements, by benefit for the person divided by size

| # | Improvement | Benefit | Evidence | Size |
|---|---|---|---|---|
| 1 | Check the link at once when the phone changes network | The picture returns in under 4 s instead of 8 (goal) | Drill: 8.4 s; two checks above 4.5 s | Small |
| 2 | Ask for images faster right after a touch or key | The answer shows up to 67 ms sooner; up to 0.9 s sooner on a slow link | 6 per second and 1 per second today; the contract allows 10 | Small |
| 3 | Send only the blocks that changed | Typing feels immediate, also away from home | 3.7 kB instead of 93 kB; at 40 ms and 1% loss, 8 kB take 62 ms and 93 kB take 315 ms | Medium |
| 4 | Smaller images while the link is slow | Movement instead of a frozen image | 960 px is 45% smaller; quality 45 only 15% | Small |
| 5 | A sharper image once the screen is still | Small text can be read with zoom | 1920 px has 2.25 times the pixels; TurboVNC does the same | Small |
| 6 | Keep the PC awake while its screen is on show | The PC on battery does not sleep during use | No such request in the agent; RustDesk has it | Small |
| 7 | Send the zoomed area at its real pixels | Text as sharp as on the monitor at 2x zoom | 114 kB instead of 343 kB for the whole screen | Medium |
| 8 | Say that the link is slow, and record delivery times | The person knows the reason; the other rows can be proved | Moonlight does it; the probe measures only on request | Small |
| 9 | Copy an image between phone and PC | A screenshot pasted without saving a file | Text only today; RustDesk carries images | Medium |
| 10 | Capture with Desktop Duplication | Less processor use on the PC (hypothesis) | Changed rectangles come from Windows | Large |
| 11 | The sound of the PC on the phone | Hear a video or a call from the PC | WASAPI loopback needs no driver | Large |
| 12 | H.264 by the encoder of the PC | Smooth video (hypothesis) | Encoder in Windows, decoder in the browsers | Large |

| # | Files | Risk | How to undo | How to prove |
|---|---|---|---|---|
| 1 | `direct-channel.ts`, `direct-channel-clock.ts`, `direct-screen-sign.ts`, `screen-page-session.ts` | A live link closed by mistake: only after an event, and only with no answer | Remove the listener | Drill step that cuts the link and fires `online`: under 4 s |
| 2 | `screen-viewer.ts`, `screen-input.ts`, `screen.page.ts` | More processor use for a moment: capped at 10 per second and 1.5 s | Boost time of 0 | Fake clock in `screen-viewer-hurry.spec.ts`; touch time in the probe |
| 3 | `contracts/agent/screen/`, `pc_screen_frame.py`, `pc_screen_worker.py`, `screen-viewer.ts`, `screen-page-picture.ts` | A wrong base image: each part names its base, and a mismatch asks for a whole image | The phone stops asking for blocks | Rebuilt image equals the whole one; bytes in the drill |
| 4 | `screen-viewer.ts`, `screen-page-session.ts` | Size going up and down: confirm before changing, wait before going back | Fixed 1280 px | Fake clock with slow answers |
| 5 | `screen-viewer.ts`, `screen-page-session.ts` | One larger image when movement returns; a blinking caret prevents it until row 3 | Fixed 1280 px | Sequence of sizes in the spec; photo of small text on a phone |
| 6 | `pc_screen_worker.py`, a new adapter | Battery use: only with images being asked for, never the display | Setting off | `powercfg /requests` during and after a session |
| 7 | The files of row 3, `screen-image-view.ts`, `screen-touch.ts` | A touch in the wrong place: it must use the area of the image on show | Ask for the whole screen | Touch at the four corners, at each zoom |
| 8 | `screen-page-notices.ts`, `screen-metrics.ts`, client telemetry | Too many notices: once per session, after 10 s | Remove the notice | Spec with slow answers; no address or content recorded |
| 9 | `pc_clipboard.py`, `clipboard.page.ts`, files channel, contract | Private content: only on a tap, never stored or logged, with the read setting that exists | Capability not announced | Same pixels on both sides; size limit refused |
| 10 | `pc_screen_capture.py`, a new adapter | Black image on some video cards: fall back to GDI | Setting back to GDI | `python -m uniover_agent.adapters.pc_screen_measure 30` before and after |
| 11 | New agent adapter, new channel, a player in the web app | Private sound: off by default, visible on the PC, with its own permission | Capability not announced | Tone on the PC recognised on the phone; delay under 200 ms |
| 12 | Agent encoder, contract, `screen-page-picture.ts` | Differences between cards and browsers: JPEG stays as the fallback | Capability not announced | Images per second, delay and battery on two PCs and two phones |

Notes on the larger rows:

- **1.** Two limits have to give way: the 4.5 s of the channel and the 4.5 s in which the picture still counts as arriving.
- **3.** Compare block by block with the last image sent; 128 px blocks took 1.4 ms per image here. With more than half
  of the blocks changed, send the whole image. It also makes row 5 cheaper and reduces the need for row 12.
- **10.** Do it by `ctypes`, as `pc_audio.py` does. DXcam (MIT, last release in March 2026) also requires NumPy and comtypes.
- **11.** Start without a codec: 24 kHz, mono, 16 bits is 384 kbit/s. The Python packages for Opus had their last release
  in 2018 and 2020, and the FFmpeg one is excluded from the agent on purpose.
- **12.** Only after 3 and 10, and only if a measurement shows that video still stutters.

### Hypotheses and how to settle them

| Hypothesis | Test |
|---|---|
| GDI capture dominates the processor use of the PC | `python -m uniover_agent.adapters.pc_screen_measure 30` on Windows, with a still screen and with a video |
| A phone that changes network takes about as long as the drill | With the screen open, turn the Wi-Fi of the phone off and on; time it on video, ten times |
| The PC on battery sleeps during a view | Sleep time of 1 minute on battery, only watching the screen for 3 minutes |
| Images cost more battery than the lit display | One hour with the screen on show and one hour on the touchpad page, same brightness |

## Already there

Proposals that came up in the sources and that the code already covers:

- The phone display stays on while the PC is in use, by preference (`shared/input/screen-wake-lock.ts`).
- A hidden page pauses the images and keeps the session for 30 s (`screen-page-background.ts`).
- A dropped channel does not end the picture, and a session is renewed before its limit (`screen-page-link.ts`).
- Images never pile up: one request at a time, and stale cursor positions are dropped.
- Pointer movement goes on a channel without retransmission, as a running total, so a lost message loses no path.
- Direct touch, drag, right click, scroll and zoom, with protection against a change of monitors (`screen-touch.ts`).
- Resumable files with a check of each block (`files-transfer.ts`), and turning on the PC from the phone or another PC.
- The installer turns off sleep on mains power, so row 6 matters mostly on battery.

## Refused

| Idea | Reason |
|---|---|
| Relay server or an open port on the router | Needs a server or exposes the PC; already decided in ADR 0034 |
| Copying code from Sunshine, Moonlight or RustDesk | Their licenses ([GPL][sun-lic], [GPL][ml-lic], [AGPL][rd-lic]) conflict with the one of this repository; only ideas are used |
| Lower minimum retransmission time in the library, 0.4 s as in [Chromium's SCTP][dcsctp] | Measured: same median (315 and 316 ms for 93 kB at 40 ms and 1% loss); it could only help rare tails |
| Channel without retransmission for the images | One lost packet spoils a whole JPEG; row 3 reduces the loss at its source |
| Lower JPEG quality as the first answer to a slow link | 15% fewer bytes for worse text; a smaller size gives 45% |
| WebP instead of JPEG | 85 kB instead of 93 kB, but 16 ms instead of 1.9 ms per image |
| Error correcting packets, as Sunshine has | They suit video that never retransmits; here they would add bytes to a reliable channel |
| All monitors in one image | Text gets too small on a phone; choosing one monitor already works |
| Automatic clipboard in both directions | Copied passwords would travel without a request; it stays on a tap |
| Turning off the monitor or muting the PC when a view starts | Acts on the PC without a request |
| Virtual display driver | Another driver to install and keep up to date, for a gain the phone hardly shows |

## The first three to build

### 1. Check the link at once when the phone changes network

> In `apps/web/src/app/core/direct/`, make the open PC channel react to a network change. On `online` of `window` and, where
> it exists, on `change` of `navigator.connection`, send a ping at once. If the channel brings nothing within 1.5 s, end it
> with the existing reason `stalled`, so the present reconnection and its waits apply unchanged. Several events in a row
> count as one. Any answer cancels the deadline. A picture still arriving must not delay this check. The picture has its own
> connection, which counts as alive for 4.5 s after its last bytes (`IMAGE_SILENCE_MS`): after an event, only bytes that
> arrived since the event count, both in `DirectScreenSign` and in `outlivesChannel` of `screen-page-session.ts`. Otherwise
> the new channel would keep a dead picture. Without an event nothing changes. Remove the listeners when the channel closes.
> Write the tests first, with a fake clock, in the specs of the files you touch: an answer in time keeps the channel and the
> picture, silence ends the channel at 1.5 s, a picture with no bytes since the event is opened again, two events make one
> check, no event keeps the times of today. Add to `apps/web/e2e/pc/pc-screen-drill.spec.ts` a step that cuts the link and
> fires `online`, with a limit of 4 s to a new picture. Do not change the agent or the contract.

### 2. Ask for images faster right after a touch or key

> In `apps/web/src/app/modules/pc/data/screen-viewer.ts`, give `ScreenFrameLoop` a method `hurry()`. For 1.5 s after the last
> call, requests carry `fps: 10` (the limit of `pc.screen.get.v1`) and wait 100 ms between them, also when the round trip is
> high. A request that is only waiting for its time is moved forward. There is still never more than one request in progress,
> and `reset` stays false. After the 1.5 s the present pace returns. Call it when a tap, a drag, a scroll, a key or typed text
> is sent to the PC with the screen on show; a hidden page or a stopped loop ignores it. Write the tests first in
> `screen-viewer-hurry.spec.ts` with a fake clock: pace during and after the boost, one request at a time, slow link, stopped loop.
> Prove it with the touch times of the existing probe before and after. Do not change the agent or the contract.

### 3. Send only the blocks that changed

> Add an optional field to `pc.screen.get.v1` with which the phone says it accepts changed blocks and names the sequence
> number of the image it has on show. An agent of before refuses unknown fields, so the agent first announces support in a new
> capability and the phone sends the field only then. The agent keeps the last reduced image it sent and splits it into
> 128 px blocks. If the base matches and at most half of the blocks changed, it answers with a new version of the binary
> header, the base number and a list of rectangles with one JPEG each; neighbouring blocks are joined. Otherwise it sends the
> whole image as today. The phone checks every rectangle against the size of the image before decoding, decodes all of them,
> then draws them together. A base that does not match, a different size, another monitor or `reset` asks for a whole image.
> The present limits of bytes and pixels apply to the sum. Phones and agents of before keep working. Write the tests first:
> contract examples, an agent test that rebuilds the image and compares it with the whole one, a rectangle outside the image
> refused, a wrong base. Prove it with the bytes per image while typing (goal: under 10 kB at 1280 px) and with the drill.

Built with these choices:

- The capability is `pc.screen.blocks.v1`, the field is `base`, and the answer is version 2 of the binary header
  (`contracts/agent/asyncapi.yaml`). The agent only declares the capability to an API that lists it in `features`.
- The joined blocks are cut to what changed in them, on the 16 px grid of the JPEG. The rectangles still decode to the
  pixels of the whole image, and a letter on the edge of two blocks costs 1.5 kB instead of 10.3 kB.
- More than 255 rectangles also bring a whole image.
- `apps/agent/tests/screen_drill.py` types a line of 40 characters on a synthetic 2560x1440 desktop, and the drill writes
  the result in its summary: 98 kB for the whole image at 1280 px, 1.1 kB (median) and 1.5 kB (largest) per image while
  typing, and 1.1 ms to compare. A real PC and phone were not measured.

[rd-qos]: https://github.com/rustdesk/rustdesk/blob/8cf22665d2fa4023bfb2f04767f30cfae449d244/src/server/video_qos.rs
[rd-video]: https://github.com/rustdesk/rustdesk/blob/8cf22665d2fa4023bfb2f04767f30cfae449d244/src/server/video_service.rs
[rd-audio]: https://github.com/rustdesk/rustdesk/blob/8cf22665d2fa4023bfb2f04767f30cfae449d244/src/server/audio_service.rs
[rd-clip]: https://github.com/rustdesk/rustdesk/blob/8cf22665d2fa4023bfb2f04767f30cfae449d244/src/clipboard.rs
[rd-conn]: https://github.com/rustdesk/rustdesk/blob/8cf22665d2fa4023bfb2f04767f30cfae449d244/src/server/connection.rs
[rd-lic]: https://github.com/rustdesk/rustdesk/blob/8cf22665d2fa4023bfb2f04767f30cfae449d244/LICENCE
[sun-lic]: https://github.com/LizardByte/Sunshine/blob/c3b0557a244d398f4d3254bf086e66da9083f7ae/LICENSE
[ml-lic]: https://github.com/moonlight-stream/moonlight-qt/blob/15b25fa0d88ac56a11e81993f94edf4684930073/LICENSE
[sun]: https://github.com/LizardByte/Sunshine/blob/c3b0557a244d398f4d3254bf086e66da9083f7ae/docs/configuration.md
[ml-pacer]: https://github.com/moonlight-stream/moonlight-qt/blob/15b25fa0d88ac56a11e81993f94edf4684930073/app/streaming/video/ffmpeg-renderers/pacer/pacer.cpp
[ml-session]: https://github.com/moonlight-stream/moonlight-qt/blob/15b25fa0d88ac56a11e81993f94edf4684930073/app/streaming/session.cpp
[tvnc]: https://github.com/TurboVNC/turbovnc/blob/e6a31885cc4637e036bdc1a8c2a0db6c9019aaa0/unix/Xvnc/programs/Xserver/Xvnc.man.in
[ddup]: https://github.com/MicrosoftDocs/win32/blob/bc82a65f74ef2c4f2f44a3d7db5f7cfebfdc3583/desktop-src/direct3ddxgi/desktop-dup-api.md
[mf]: https://github.com/MicrosoftDocs/win32/blob/bc82a65f74ef2c4f2f44a3d7db5f7cfebfdc3583/desktop-src/medfound/h-264-video-encoder.md
[loop]: https://github.com/MicrosoftDocs/win32/blob/bc82a65f74ef2c4f2f44a3d7db5f7cfebfdc3583/desktop-src/CoreAudio/loopback-recording.md
[acquire]: https://github.com/MicrosoftDocs/sdk-api/blob/656e9656bfaef34dd29cd7ee9e1146aec17e924c/sdk-api-src/content/dxgi1_2/nf-dxgi1_2-idxgioutputduplication-acquirenextframe.md
[awake]: https://github.com/MicrosoftDocs/sdk-api/blob/656e9656bfaef34dd29cd7ee9e1146aec17e924c/sdk-api-src/content/winbase/nf-winbase-setthreadexecutionstate.md
[wc]: https://github.com/w3c/webcodecs/blob/e3e611cc4f68610f8589ad9f70a2ef5f44f74a6b/index.src.html
[bcd-vd]: https://github.com/mdn/browser-compat-data/blob/7944de4fe6bee415fe9a593b2dc58428181bc292/api/VideoDecoder.json
[bcd-net]: https://github.com/mdn/browser-compat-data/blob/7944de4fe6bee415fe9a593b2dc58428181bc292/api/NetworkInformation.json
[stats]: https://github.com/mdn/content/blob/b7f0930346223bb7a1b2e425e7dfdc8be3a4af5d/files/en-us/web/api/rtcicecandidatepairstats/index.md
[dcsctp]: https://github.com/webrtc-mirror/webrtc/blob/3710345e71ad3a7c1f4ed4efef152fd4fc24869a/net/dcsctp/public/dcsctp_options.h
