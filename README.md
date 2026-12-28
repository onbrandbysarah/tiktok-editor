# TikTok editor by On Brand by Sarah

Private client tool. © 2026 On Brand by Sarah. All rights reserved.
This is not open source: see LICENSE. Viewing this page does not give you any rights to use it.

## Phone editor (test version)

`phone/` is a version that runs entirely in the browser on a client's phone: add one or more takes plus pictures and video pop-ups, it joins the takes, cuts the pauses, ums and repeated takes, places the pop-ups, then saves the finished video. Unfinished videos can be saved as drafts on the phone. No Claude, Google Drive or uploads. It's a plain web page (no build step): serve the folder over https. Needs iOS 16.4+ or a current Chrome. The listening model (`ears.js`) is NVIDIA Parakeet TDT-CTC 110M (CC BY 4.0, 137 MB, kept on the phone after the first time). It writes down a phrase that was said twice, which Whisper skips, and is several times faster. Tests: `node --test phone/test/cuts.test.mjs`.

Clients open it on an FG Funnels page (`phone/fg-page-code.txt` is the code on that page). The page loads the version named in `phone/release.txt` on main. To release: merge the change, then put that commit's full id in `phone/release.txt`.
