#!/usr/bin/env python3
"""
本地高精度 3D 人体姿态与手势推理后端（WebSocket）
融合 OpenMMLab RTMPose（抗遮挡高精度 2D）+ MediaPipe Heavy C++（3D 深度）+ HandLandmarker（21 点手势与掌心）
"""

import asyncio
import base64
import json
import os
import time
from pathlib import Path

import cv2
import edge_tts
import mediapipe as mp
import numpy as np
import websockets
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

ROOT_DIR = Path(__file__).resolve().parent.parent
POSE_MODEL_PATH = str(ROOT_DIR / "models" / "pose_landmarker_heavy.task")
HAND_MODEL_PATH = str(ROOT_DIR / "models" / "hand_landmarker.task")


class HybridPoseEngine:
    def __init__(self):
        print("[Backend] Initializing MediaPipe Heavy + HandLandmarker (Native C++ VIDEO)...")
        self.pose_detector = mp_vision.PoseLandmarker.create_from_options(
            mp_vision.PoseLandmarkerOptions(
                base_options=mp_python.BaseOptions(model_asset_path=POSE_MODEL_PATH),
                running_mode=mp_vision.RunningMode.VIDEO,
                num_poses=1,
                min_pose_detection_confidence=0.55,
                min_pose_presence_confidence=0.55,
                min_tracking_confidence=0.6,
            )
        )
        self.hand_detector = mp_vision.HandLandmarker.create_from_options(
            mp_vision.HandLandmarkerOptions(
                base_options=mp_python.BaseOptions(model_asset_path=HAND_MODEL_PATH),
                running_mode=mp_vision.RunningMode.VIDEO,
                num_hands=2,
                min_hand_detection_confidence=0.55,
                min_hand_presence_confidence=0.55,
                min_tracking_confidence=0.6,
            )
        )
        self.frame_idx = 0
        self.last_ts_ms = 0
        self.last_hands_payload = None
        print("[Backend] All models ready!")

    def process_jpeg(self, jpeg_bytes: bytes) -> dict:
        t0 = time.perf_counter()
        arr = np.frombuffer(jpeg_bytes, dtype=np.uint8)
        bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if bgr is None:
            return {"ok": False}

        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)

        ts_ms = int(time.monotonic() * 1000)
        if ts_ms <= self.last_ts_ms:
            ts_ms = self.last_ts_ms + 1
        self.last_ts_ms = ts_ms

        # 1. 原生 C++ MediaPipe Heavy VIDEO 模式（~13ms，空间自洽零冲突）
        pose_res = self.pose_detector.detect_for_video(mp_img, ts_ms)

        # 2. 手部识别
        self.frame_idx += 1
        if self.frame_idx % 2 == 0 or self.last_hands_payload is None:
            hand_res = self.hand_detector.detect_for_video(mp_img, ts_ms)
            hands_2d = []
            hands_world = []
            handedness = []
            if hand_res and hand_res.hand_landmarks:
                for i in range(len(hand_res.hand_landmarks)):
                    hands_2d.append(
                        [{"x": float(p.x), "y": float(p.y), "z": float(p.z)} for p in hand_res.hand_landmarks[i]]
                    )
                    hands_world.append(
                        [{"x": float(p.x), "y": float(p.y), "z": float(p.z)} for p in hand_res.hand_world_landmarks[i]]
                    )
                    cat = (
                        hand_res.handedness[i][0].category_name
                        if hand_res.handedness and hand_res.handedness[i]
                        else "Right"
                    )
                    handedness.append(cat)
            self.last_hands_payload = {
                "landmarks": hands_2d,
                "worldLandmarks": hands_world,
                "handedness": handedness,
            }

        pose_landmarks = None
        pose_world = None
        if pose_res and pose_res.pose_landmarks:
            pose_landmarks = [
                {
                    "x": float(p.x),
                    "y": float(p.y),
                    "z": float(p.z),
                    "visibility": float(getattr(p, "visibility", 1.0)),
                }
                for p in pose_res.pose_landmarks[0]
            ]
            pose_world = [
                {
                    "x": float(p.x),
                    "y": float(p.y),
                    "z": float(p.z),
                    "visibility": float(getattr(p, "visibility", 1.0)),
                }
                for p in pose_res.pose_world_landmarks[0]
            ]

        infer_ms = (time.perf_counter() - t0) * 1000.0
        return {
            "ok": True,
            "engine": "python-mp-heavy",
            "inferMs": round(infer_ms, 1),
            "landmarks2D": pose_landmarks,
            "worldLandmarks": pose_world,
            "hands": self.last_hands_payload,
        }


ENGINE = None
TTS_CACHE = {}
MAX_TTS_CACHE = 48


async def synthesize_tts_b64(text: str, voice: str = "zh-CN-XiaoxiaoNeural", rate: str = "+4%") -> str:
    key = (voice, rate, text)
    if key in TTS_CACHE:
        return TTS_CACHE[key]
    comm = edge_tts.Communicate(text, voice, rate=rate)
    chunks = []
    async for ch in comm.stream():
        if ch.get("type") == "audio":
            chunks.append(ch["data"])
    b64 = base64.b64encode(b"".join(chunks)).decode("ascii")
    if len(TTS_CACHE) >= MAX_TTS_CACHE:
        TTS_CACHE.pop(next(iter(TTS_CACHE)))
    TTS_CACHE[key] = b64
    return b64


async def handle_client(websocket):
    global ENGINE
    print(f"[Backend] Client connected: {websocket.remote_address}")
    try:
        async for message in websocket:
            if isinstance(message, bytes):
                result = ENGINE.process_jpeg(message)
                await websocket.send(json.dumps(result))
            elif message == "ping":
                await websocket.send(json.dumps({"ok": True, "pong": True, "engine": "python-mp-heavy"}))
            elif isinstance(message, str) and message.startswith("{"):
                try:
                    payload = json.loads(message)
                    if payload.get("cmd") == "tts":
                        text = str(payload.get("text", "")).strip()
                        voice = str(payload.get("voice") or "zh-CN-XiaoxiaoNeural")
                        rate = str(payload.get("rate") or "+4%")
                        req_id = payload.get("reqId")
                        if text:
                            audio_b64 = await synthesize_tts_b64(text, voice=voice, rate=rate)
                            await websocket.send(
                                json.dumps({
                                    "ok": True,
                                    "type": "tts",
                                    "reqId": req_id,
                                    "audioBase64": audio_b64,
                                    "mime": "audio/mpeg",
                                })
                            )
                except Exception as exc:
                    await websocket.send(json.dumps({"ok": False, "type": "tts", "error": str(exc)}))
    except websockets.exceptions.ConnectionClosed:
        pass
    finally:
        print("[Backend] Client disconnected")


async def main():
    global ENGINE
    ENGINE = HybridPoseEngine()
    port = int(os.environ.get("POSE_WS_PORT", "8766"))
    async with websockets.serve(handle_client, "127.0.0.1", port, max_size=2 * 1024 * 1024):
        print(f"[Backend] High-Precision Pose WebSocket running at ws://127.0.0.1:{port}")
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
