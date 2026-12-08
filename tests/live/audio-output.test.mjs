import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import mysql from "mysql2/promise";

const baseURL = process.env.APP_URL || "http://localhost:3000";

async function requestStatus(url, options = {}) {
  try {
    const response = await fetch(url, options);
    return { available: response.ok, response };
  } catch {
    return { available: false, response: null };
  }
}

test("a remote participant's microphone is played through a dedicated audio output", { timeout: 90_000 }, async () => {
  const health = await requestStatus(`${baseURL}/login`);
  assert.equal(health.available, true, "the EduFusion development server must be running for the live audio test");

  const browser = await chromium.launch({
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      // Chrome hides local IPs behind mDNS names; in a headless run that
      // resolution fails and the two test browsers never connect.
      "--disable-features=WebRtcHideLocalIpsWithMdns",
    ],
  });

  const database = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });
  const [students] = await database.query(
    "SELECT admission_no FROM students WHERE status = 'Active' ORDER BY id LIMIT 1",
  );
  await database.end();
  const admissionNo = students[0]?.admission_no;
  assert.ok(admissionNo, "an active student is required for the live audio test");

  const teacherContext = await browser.newContext();
  await teacherContext.addInitScript(() => {
    const originalPlay = HTMLMediaElement.prototype.play;
    window.__allowRemoteAudio = false;
    window.__remoteAudioAttempted = false;
    window.__remoteAudioRejections = 0;
    document.addEventListener("pointerdown", () => {
      if (window.__remoteAudioAttempted) window.__allowRemoteAudio = true;
    }, { capture: true });
    HTMLMediaElement.prototype.play = function (...args) {
      if (this.tagName === "AUDIO" && this.hasAttribute("data-live-audio-peer")) {
        window.__remoteAudioAttempted = true;
        if (!window.__allowRemoteAudio) {
          window.__remoteAudioRejections += 1;
          return Promise.reject(new DOMException("Audio playback needs a user gesture.", "NotAllowedError"));
        }
      }
      return originalPlay.apply(this, args);
    };
  });
  const studentContext = await browser.newContext();
  let callId = 0;

  try {
    const login = await teacherContext.request.post(`${baseURL}/api/auth/login`, {
      data: { email: "admin@edufusion.edu", password: "password123" },
    });
    assert.equal(login.ok(), true, "the test teacher could not sign in");

    const title = `Audio output test ${Date.now()}`;
    const createdResponse = await teacherContext.request.post(`${baseURL}/api/lms/live-classes`, {
      data: {
        action: "create",
        kind: "call",
        title,
        className: "All Classes",
        teacherName: "Audio Test Teacher",
        durationMinutes: 5,
      },
    });
    const created = await createdResponse.json();
    assert.equal(createdResponse.ok(), true, `the test call could not be created: ${JSON.stringify(created)}`);
    callId = Number(created.id);
    const code = String(created.roomCode);

    const teacher = await teacherContext.newPage();
    await teacher.goto(`${baseURL}/lms/video-call-class`);
    const callRow = teacher.locator("article").filter({ has: teacher.locator(`em:text-is("${code}")`) });
    await callRow.getByRole("button", { name: "Open room" }).click();
    await teacher.locator("span").filter({ hasText: new RegExp(`^${code}$`) }).waitFor({ timeout: 20_000 });
    await teacher.getByText(/1 in room/).waitFor({ timeout: 20_000 });
    await teacher.getByText(/you are live/).waitFor({ timeout: 20_000 });

    const student = await studentContext.newPage();
    await student.goto(`${baseURL}/live/join/${code}`, { waitUntil: "networkidle" });
    await student.waitForFunction(() => {
      const input = document.querySelector('input[placeholder="ADM-0001"]');
      return !!input && Object.keys(input).some((key) => (
        key.startsWith("__reactProps$") && typeof input[key]?.onChange === "function"
      ));
    }, null, { timeout: 20_000 });
    const admissionInput = student.getByLabel("Admission number");
    await admissionInput.fill(admissionNo);

    const joinResponsePromise = student.waitForResponse(
      (response) => response.url().includes("/api/lms/live-classes/join"),
      { timeout: 20_000 },
    );
    await student.getByRole("button", { name: /Join class/ }).click();
    const joinResponse = await joinResponsePromise;
    const joinPayload = await joinResponse.json();
    assert.equal(joinResponse.ok(), true, `the student could not join: ${JSON.stringify(joinPayload)}`);
    await student.getByText("Audio Test Teacher", { exact: false }).first().waitFor({ timeout: 20_000 });
    await student.getByText(/you are live/).waitFor({ timeout: 20_000 });

    const teacherAudio = teacher.locator("audio[data-live-audio-peer]");
    await teacherAudio.first().waitFor({ state: "attached", timeout: 20_000 });
    await teacher.waitForFunction(() => window.__remoteAudioRejections > 0, null, { timeout: 20_000 });

    const initiallyBlocked = await teacherAudio.first().evaluate((element) => {
      element.autoplay = false;
      element.pause();
      return element.paused;
    });
    assert.equal(initiallyBlocked, true, "the test did not block remote audio before the user gesture");

    // A trusted click supplies the browser gesture that unlocks media playback.
    await teacher.mouse.click(40, 40);
    await teacher.waitForFunction(() => {
      const audio = document.querySelector("audio[data-live-audio-peer]");
      const track = audio?.srcObject?.getAudioTracks()[0];
      return !!audio && !audio.paused && !audio.error && !!track && track.readyState === "live" && !track.muted;
    }, null, { timeout: 20_000 });

    const playback = await teacherAudio.first().evaluate((element) => ({
      paused: element.paused,
      muted: element.muted,
      volume: element.volume,
      error: element.error ? element.error.message : null,
      tracks: element.srcObject
        ? element.srcObject.getAudioTracks().map((track) => ({
            enabled: track.enabled,
            muted: track.muted,
            readyState: track.readyState,
          }))
        : [],
    }));

    assert.equal(playback.paused, false, "the remote microphone output is not playing");
    assert.equal(playback.muted, false, "the remote microphone output is muted");
    assert.equal(playback.volume, 1, "the remote microphone output volume is zero");
    assert.equal(playback.error, null, "the remote microphone output has a playback error");
    assert.equal(playback.tracks.length, 1, "the remote microphone track is not attached");
    assert.equal(playback.tracks[0].readyState, "live", "the remote microphone track is not live");
    assert.equal(playback.tracks[0].muted, false, "the remote microphone track carries no media");

    // The track must actually carry audio samples, not just a live track.
    const remotePeak = await teacherAudio.first().evaluate(async (element) => {
      const context = new AudioContext();
      const source = context.createMediaStreamSource(element.srcObject);
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      await context.resume();
      const samples = new Float32Array(analyser.fftSize);
      let peak = 0;
      for (let index = 0; index < 40; index += 1) {
        analyser.getFloatTimeDomainData(samples);
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await context.close();
      return peak;
    });
    assert.ok(remotePeak > 0.01, `the remote microphone carries silence (peak ${remotePeak})`);

    // The room must show whether the local microphone is really capturing sound.
    await teacher.locator('[data-mic-state="live"]').waitFor({ timeout: 15_000 });
    await teacher.getByRole("button", { name: "Mute" }).click();
    await teacher.locator('[data-mic-state="muted"]').waitFor({ timeout: 15_000 });

    const teacherVideo = teacher.locator("video[data-live-video-peer]").first();
    await teacher.waitForFunction(() => {
      const video = document.querySelector("video[data-live-video-peer]");
      const track = video?.srcObject?.getVideoTracks()[0];
      return !!video && !video.paused && !video.error && video.currentTime > 0 && !!track && track.readyState === "live" && !track.muted;
    }, null, { timeout: 20_000 });
    const videoPlayback = await teacherVideo.evaluate((element) => ({
      paused: element.paused,
      muted: element.muted,
      readyState: element.readyState,
      currentTime: element.currentTime,
      tracks: element.srcObject
        ? element.srcObject.getVideoTracks().map((track) => ({
            muted: track.muted,
            readyState: track.readyState,
          }))
        : [],
    }));
    assert.equal(videoPlayback.paused, false, "the remote video stopped playing");
    assert.equal(videoPlayback.muted, true, "remote video would play a duplicate audio stream");
    assert.equal(videoPlayback.readyState >= 1, true, "the remote video has no media metadata");
    assert.equal(videoPlayback.currentTime > 0, true, "the remote video is not advancing");
    assert.equal(videoPlayback.tracks.length, 1, "the remote video track is not attached");
    assert.equal(videoPlayback.tracks[0].readyState, "live", "the remote video track is not live");
    assert.equal(videoPlayback.tracks[0].muted, false, "the remote video track carries no media");
  } finally {
    if (callId) {
      await teacherContext.request.post(`${baseURL}/api/lms/live-classes`, {
        data: { action: "delete", id: callId },
      }).catch(() => undefined);
    }
    await browser.close();
  }
});
