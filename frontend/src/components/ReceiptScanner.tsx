import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Camera,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  ScanLine,
} from "lucide-react";
import type { IScannerControls } from "@zxing/browser";
import { api } from "../api";
import type { ReceiptPreview } from "../types";
import { Modal } from "./ui";

type Highlight = { left: number; top: number; width: number; height: number };

async function makeReader() {
  const { BrowserQRCodeReader } = await import("@zxing/browser");
  const { DecodeHintType } = await import("@zxing/library");
  const hints = new Map();
  hints.set(DecodeHintType.TRY_HARDER, true);
  return new BrowserQRCodeReader(hints, { delayBetweenScanAttempts: 120 });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image"));
    img.src = url;
  });
}

function drawScaled(
  img: HTMLImageElement,
  maxSide: number,
  enhance: boolean,
): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  if (enhance) {
    ctx.filter = "grayscale(1) contrast(1.6) brightness(1.1)";
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export default function ReceiptScanner({
  onClose,
  onScanned,
}: {
  onClose: () => void;
  onScanned: (receipt: ReceiptPreview) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls | null>(null);
  const active = useRef(true);
  const cameraRequest = useRef(0);
  const reading = useRef(false);
  const foundTimer = useRef(0);
  const [camera, setCamera] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [slow, setSlow] = useState(false);
  const [stage, setStage] = useState<"photo" | "lookup">("lookup");
  const [torchOn, setTorchOn] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [highlight, setHighlight] = useState<Highlight | null>(null);

  const videoTrack = (): MediaStreamTrack | null => {
    const stream = video.current?.srcObject;
    return stream instanceof MediaStream
      ? (stream.getVideoTracks()[0] ?? null)
      : null;
  };

  const toggleTorch = async () => {
    const track = videoTrack();
    if (!track) return;
    try {
      const { BrowserCodeReader } = await import("@zxing/browser");
      await BrowserCodeReader.mediaStreamSetTorch(track, !torchOn);
      if (active.current) setTorchOn(!torchOn);
    } catch {
      if (active.current) setTorchAvailable(false);
    }
  };

  const stopCamera = () => {
    cameraRequest.current++;
    controls.current?.stop();
    controls.current = null;
    setCamera(false);
    setTorchOn(false);
    setTorchAvailable(false);
  };

  const load = async (raw: string) => {
    if (reading.current) return;
    reading.current = true;
    stopCamera();
    setHighlight(null);
    setQr(raw);
    setStage("lookup");
    setBusy(true);
    setError("");
    try {
      const receipt = await api<ReceiptPreview>("receipts/preview", "POST", {
        qr: raw,
      });
      if (active.current) onScanned(receipt);
    } catch (e) {
      if (active.current) setError((e as Error).message);
    } finally {
      reading.current = false;
      if (active.current) setBusy(false);
    }
  };

  const boxFromResult = (
    result: { getResultPoints(): { getX(): number; getY(): number }[] },
    el: HTMLVideoElement,
  ): Highlight | null => {
    const points = result.getResultPoints();
    if (!points.length || !el.videoWidth || !el.videoHeight) return null;
    const xs = points.map((p) => p.getX()),
      ys = points.map((p) => p.getY());
    const scale = Math.max(
      el.clientWidth / el.videoWidth,
      el.clientHeight / el.videoHeight,
    );
    const dx = (el.clientWidth - el.videoWidth * scale) / 2,
      dy = (el.clientHeight - el.videoHeight * scale) / 2;
    const x1 = Math.min(...xs) * scale + dx,
      y1 = Math.min(...ys) * scale + dy,
      x2 = Math.max(...xs) * scale + dx,
      y2 = Math.max(...ys) * scale + dy;
    const pad = Math.max(x2 - x1, y2 - y1) * 0.18 + 10;
    return {
      left: Math.max(0, x1 - pad),
      top: Math.max(0, y1 - pad),
      width: Math.min(el.clientWidth, x2 + pad) - Math.max(0, x1 - pad),
      height: Math.min(el.clientHeight, y2 + pad) - Math.max(0, y1 - pad),
    };
  };

  const start = async () => {
    const request = ++cameraRequest.current;
    setError("");
    setCameraReady(false);
    setCamera(true);
    setHighlight(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error();
      const reader = await makeReader();
      if (!active.current || request !== cameraRequest.current) return;
      const scanner = await reader.decodeFromConstraints(
        {
          audio: false,
          video: {
            facingMode: "environment",
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        },
        video.current!,
        (result, _, scannerControls) => {
          if (!active.current || request !== cameraRequest.current) {
            scannerControls.stop();
            return;
          }
          if (result && !reading.current && !foundTimer.current) {
            const el = video.current;
            const box = el ? boxFromResult(result, el) : null;
            if (box) setHighlight(box);
            reading.current = true;
            foundTimer.current = window.setTimeout(() => {
              foundTimer.current = 0;
              reading.current = false;
              void load(result.getText());
            }, 500);
          }
        },
      );
      if (
        !active.current ||
        reading.current ||
        request !== cameraRequest.current
      )
        scanner.stop();
      else {
        controls.current = scanner;
        const track = videoTrack();
        if (track) {
          import("@zxing/browser").then(({ BrowserCodeReader }) => {
            if (active.current && request === cameraRequest.current)
              setTorchAvailable(
                BrowserCodeReader.mediaStreamIsTorchCompatibleTrack(track),
              );
          });
        }
      }
    } catch {
      if (active.current && request === cameraRequest.current) {
        setCamera(false);
        setError(
          "Камера недоступна. Разрешите доступ к камере или выберите фото QR-кода.",
        );
      }
    }
  };

  useEffect(() => {
    active.current = true;
    void start();
    return () => {
      active.current = false;
      cameraRequest.current++;
      window.clearTimeout(foundTimer.current);
      controls.current?.stop();
    };
  }, []);

  useEffect(() => {
    setSlow(false);
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  const photo = async (file?: File) => {
    if (!file || reading.current) return;
    stopCamera();
    setHighlight(null);
    setBusy(true);
    setError("");
    setStage("photo");
    const url = URL.createObjectURL(file);
    try {
      const reader = await makeReader();
      const img = await loadImage(url);
      let text = "";
      for (const [maxSide, enhance] of [
        [2200, false],
        [1400, true],
        [900, false],
      ] as const) {
        try {
          text = reader
            .decodeFromCanvas(drawScaled(img, maxSide, enhance))
            .getText();
          break;
        } catch {
          /* пробуем другой вариант кадра */
        }
      }
      if (!text)
        text = (await reader.decodeFromImageElement(img)).getText();
      if (active.current) await load(text);
    } catch {
      if (active.current)
        setError(
          "QR-код не найден. Выберите чёткое фото кода крупным планом или вставьте его текст.",
        );
    } finally {
      URL.revokeObjectURL(url);
      if (active.current) setBusy(false);
    }
  };

  return (
    <Modal title="Сканировать чек" onClose={onClose}>
      <div className="form receipt-scanner">
        <div className={"scanner-viewfinder" + (busy ? " is-loading" : "")}>
          <video
            ref={video}
            className={"receipt-camera" + (!camera || busy ? " hidden" : "")}
            onPlaying={() => setCameraReady(true)}
            onError={() => {
              if (!camera || busy) return;
              stopCamera();
              setError(
                "Не удалось включить камеру. Попробуйте ещё раз или загрузите фото QR-кода.",
              );
            }}
            muted
            playsInline
            aria-label="Камера для сканирования чека"
          />
          {busy ? (
            <div className="scanner-loading" role="status" aria-live="polite">
              <div className="spinner" />
              <strong>
                {stage === "photo" ? "Читаем QR-код…" : "Загружаем покупки…"}
              </strong>
              <p>
                {slow
                  ? "Сервису нужно чуть больше времени. Подождём ещё немного."
                  : stage === "photo"
                    ? "Ищем код на фотографии"
                    : "Сумму и дату возьмём из чека"}
              </p>
              <small>Загрузка может занять до 25 секунд</small>
            </div>
          ) : (
            <>
              {!highlight && (
                <div className="scanner-reticle">
                  <ScanLine size={48} strokeWidth={1} />
                </div>
              )}
              {highlight && (
                <div
                  className="scanner-hit"
                  style={{
                    left: highlight.left,
                    top: highlight.top,
                    width: highlight.width,
                    height: highlight.height,
                  }}
                >
                  <span>Код найден</span>
                </div>
              )}
              {torchAvailable && camera && (
                <button
                  type="button"
                  className={"scanner-torch" + (torchOn ? " is-on" : "")}
                  onClick={toggleTorch}
                  aria-label={torchOn ? "Выключить фонарик" : "Включить фонарик"}
                  aria-pressed={torchOn}
                >
                  {torchOn ? <FlashlightOff size={20} /> : <Flashlight size={20} />}
                </button>
              )}
              <div className="scanner-caption">
                <strong>
                  {highlight
                    ? "Сканируем чек…"
                    : camera
                      ? cameraReady
                        ? "Наведите камеру на QR-код"
                        : "Включаем камеру…"
                      : "Добавьте фото QR-кода"}
                </strong>
                <span>
                  {camera
                    ? "Держите чек ровно — код считаем автоматически"
                    : "Код должен быть целиком в кадре"}
                </span>
              </div>
            </>
          )}
        </div>
        {error && (
          <p className="scanner-error" role="alert">
            {error}
          </p>
        )}
        {!busy && (
          <div className="receipt-scan-actions">
            {!camera && (
              <button type="button" className="button" onClick={start}>
                <Camera size={18} />
                Включить камеру
              </button>
            )}
            <label className="button receipt-photo">
              <ImagePlus size={18} />
              {camera ? "Выбрать фото" : "Загрузить фото"}
              <input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  void photo(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        )}
        {!busy && (
          <details className="scanner-manual">
            <summary>У меня есть текст QR-кода</summary>
            <label>
              Вставьте текст кода
              <textarea
                rows={3}
                maxLength={512}
                value={qr}
                onChange={(e) => setQr(e.target.value)}
                placeholder="Скопируйте строку из приложения для чтения QR"
              />
            </label>
            <button
              type="button"
              className="button primary"
              disabled={!qr.trim()}
              onClick={() => load(qr.trim())}
            >
              Найти чек
            </button>
          </details>
        )}
        <button
          type="button"
          className="text-button scanner-back"
          onClick={onClose}
        >
          <ArrowLeft size={16} />
          {busy ? "Отменить загрузку" : "Назад"}
        </button>
      </div>
    </Modal>
  );
}
