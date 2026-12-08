import test from "node:test";
import assert from "node:assert/strict";
import {
  attachMediaStream,
  audioLevel,
  connectionMediaAction,
  isTerminalConnectionState,
  keepCapturedStream,
  resumeMediaOutputs,
  selectLatestRemoteTracks,
} from "../../src/lib/live-media.ts";

test("the audio level reports silence and a real signal", () => {
  assert.equal(audioLevel(new Float32Array(64)), 0);
  assert.ok(Math.abs(audioLevel(new Float32Array([1, -1])) - 1) < 0.001);
  assert.ok(Math.abs(audioLevel(new Float32Array([0.5, -0.5])) - 0.5) < 0.001);
});

test("a disconnected peer stays attached while failed and closed peers are removed", () => {
  assert.equal(isTerminalConnectionState("disconnected"), false);
  assert.equal(isTerminalConnectionState("failed"), true);
  assert.equal(isTerminalConnectionState("closed"), true);
  assert.equal(connectionMediaAction("disconnected"), "keep");
  assert.equal(connectionMediaAction("connected"), "reattach");
  assert.equal(connectionMediaAction("failed"), "remove");
  assert.equal(connectionMediaAction("closed"), "remove");
});

test("attaching a replacement remote stream updates the element and starts playback", async () => {
  const first = { id: "first" };
  const replacement = { id: "replacement" };
  let attached = first;
  let playCount = 0;
  const element = {
    get srcObject() {
      return attached;
    },
    set srcObject(value) {
      attached = value;
    },
    async play() {
      playCount += 1;
    },
  };

  await attachMediaStream(element, replacement);

  assert.equal(attached, replacement);
  assert.equal(playCount, 1);
});

test("a video-only replacement does not discard audio received earlier", () => {
  const current = [
    { id: "old-audio", kind: "audio" },
    { id: "old-video", kind: "video" },
  ];
  const incoming = [{ id: "new-video", kind: "video" }];

  const selected = selectLatestRemoteTracks(current, incoming);

  assert.deepEqual(selected.map((track) => track.id), ["old-audio", "new-video"]);
});

test("a microphone stream that arrives after leaving stops immediately", () => {
  let stopped = 0;
  const stream = {
    getTracks() {
      return [{ stop() { stopped += 1; } }];
    },
  };

  assert.equal(keepCapturedStream(false, stream), false);
  assert.equal(stopped, 1);
  assert.equal(keepCapturedStream(true, stream), true);
  assert.equal(stopped, 1);
});

test("blocked audio outputs are retried on the next user interaction", async () => {
  const calls = new Map();
  const first = {
    play() {
      calls.set("first", (calls.get("first") || 0) + 1);
      return Promise.reject(new Error("blocked until a gesture"));
    },
  };
  const second = {
    play() {
      calls.set("second", (calls.get("second") || 0) + 1);
      return Promise.resolve();
    },
  };

  const stillBlocked = await resumeMediaOutputs([first, second]);

  assert.equal(calls.get("first"), 1);
  assert.equal(calls.get("second"), 1);
  assert.equal(stillBlocked, true);
});
