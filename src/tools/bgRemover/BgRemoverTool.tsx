import React, {useCallback, useEffect, useRef, useState} from 'react';
import {removeBackground, type Config} from '@imgly/background-removal';
import {ClipboardPaste, Cpu, Download, Image as ImageIcon, MoveHorizontal, RotateCcw, Upload} from 'lucide-react';
import {formatBytes} from '../../utils/audioUtils';
import type {Language} from '../stems/StemsTool';

interface BgRemoverToolProps {
  lang: Language;
}

type ModelPrecision = 'isnet_quint8' | 'isnet_fp16';
type BgExportMode = 'transparent' | 'white' | 'black' | 'custom';

export const BgRemoverTool: React.FC<BgRemoverToolProps> = ({lang}) => {
  const isAr = lang === 'ar';

  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [resultBlob, setResultBlob] = useState<Blob | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<{width: number; height: number} | null>(null);

  const [modelPrecision, setModelPrecision] = useState<ModelPrecision>('isnet_quint8');
  const [device, setDevice] = useState<'gpu' | 'cpu'>('gpu');
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  const [progressPct, setProgressPct] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Interactive Before/After comparison slider
  const [sliderPos, setSliderPos] = useState(50);
  const [isSliding, setIsSliding] = useState(false);

  // Export background options
  const [bgMode, setBgMode] = useState<BgExportMode>('transparent');
  const [customColor, setCustomColor] = useState('#2563eb');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const compareBoxRef = useRef<HTMLDivElement>(null);

  const cleanupUrls = useCallback((orig: string | null, res: string | null) => {
    if (orig) URL.revokeObjectURL(orig);
    if (res) URL.revokeObjectURL(res);
  }, []);

  useEffect(() => {
    return () => {
      cleanupUrls(originalUrl, resultUrl);
    };
  }, [cleanupUrls, originalUrl, resultUrl]);

  const processImage = useCallback(
    async (file: File, precisionOverride?: ModelPrecision, deviceOverride?: 'gpu' | 'cpu') => {
      if (!file.type.startsWith('image/')) {
        setErrorMessage(
          isAr ? 'يرجى اختيار صورة صالحة (JPG, PNG, WebP).' : 'Please select a valid image (JPG, PNG, WebP).',
        );
        return;
      }

      const activePrecision = precisionOverride ?? modelPrecision;
      const activeDevice = deviceOverride ?? device;

      setErrorMessage(null);
      setIsProcessing(true);
      setProgressPct(4);
      setProgressLabel(
        isAr ? 'جاري تهيئة نموذج عزل الخلفية داخل المتصفح...' : 'Preparing local AI segmentation model...',
      );

      const nextOrigUrl = URL.createObjectURL(file);
      setOriginalFile(file);
      setOriginalUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextOrigUrl;
      });
      setResultBlob(null);
      setResultUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });

      // Read natural image dimensions
      const imgProbe = new Image();
      imgProbe.onload = () => {
        setDimensions({width: imgProbe.naturalWidth, height: imgProbe.naturalHeight});
      };
      imgProbe.src = nextOrigUrl;

      const runInference = async (targetDevice: 'gpu' | 'cpu') => {
        const config: Config = {
          model: activePrecision,
          device: targetDevice,
          proxyToWorker: true,
          output: {
            format: 'image/png',
            quality: 1,
          },
          progress: (key, current, total) => {
            const pct = total > 0 ? Math.round((current / total) * 100) : 0;
            setProgressPct(Math.max(5, Math.min(99, pct)));
            if (key.startsWith('fetch:')) {
              setProgressLabel(
                isAr
                  ? `جاري تنزيل بيانات النموذج إلى الكاش المحلي (${pct}%)...`
                  : `Downloading & caching AI model weights (${pct}%)...`,
              );
            } else if (key.startsWith('compute:')) {
              setProgressLabel(
                isAr
                  ? `جاري عزل العنصر الأساسي وإزالة الخلفية (${pct}%)...`
                  : `Segmenting subject & removing background (${pct}%)...`,
              );
            }
          },
        };
        return await removeBackground(file, config);
      };

      try {
        let outBlob: Blob;
        try {
          outBlob = await runInference(activeDevice);
        } catch (gpuErr) {
          if (activeDevice === 'gpu') {
            setDevice('cpu');
            outBlob = await runInference('cpu');
          } else {
            throw gpuErr;
          }
        }

        const nextResUrl = URL.createObjectURL(outBlob);
        setResultBlob(outBlob);
        setResultUrl(nextResUrl);
        setSliderPos(50);
        setProgressPct(100);
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر معالجة الصورة. تأكد من اتصالك بالإنترنت في المرة الأولى لتحميل النموذج.'
              : 'Failed to process image. Ensure internet connection on first run to cache the model.',
        );
      } finally {
        setIsProcessing(false);
      }
    },
    [device, isAr, modelPrecision],
  );

  // Global Ctrl+V / Cmd+V paste support
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const pastedBlob = item.getAsFile();
          if (pastedBlob) {
            const namedFile = new File([pastedBlob], `pasted-image-${Date.now()}.png`, {
              type: pastedBlob.type || 'image/png',
            });
            processImage(namedFile);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [processImage]);

  const updateSliderFromPointer = useCallback((clientX: number) => {
    const box = compareBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const ratio = ((clientX - rect.left) / rect.width) * 100;
    setSliderPos(Math.max(0, Math.min(100, ratio)));
  }, []);

  useEffect(() => {
    if (!isSliding) return;
    const onMove = (e: PointerEvent) => updateSliderFromPointer(e.clientX);
    const onUp = () => setIsSliding(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [isSliding, updateSliderFromPointer]);

  const activeFillColor =
    bgMode === 'transparent' ? null : bgMode === 'white' ? '#ffffff' : bgMode === 'black' ? '#000000' : customColor;

  const handleDownload = useCallback(async () => {
    if (!resultBlob || !resultUrl) return;

    const baseName = (originalFile?.name || 'image').replace(/\.[^/.]+$/, '');

    if (!activeFillColor) {
      const a = document.createElement('a');
      a.href = resultUrl;
      a.download = `${baseName}_nobg.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    // Composite foreground over chosen solid background using an offscreen Canvas
    const img = new Image();
    img.src = resultUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load cutout for compositing'));
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = activeFillColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);

    canvas.toBlob((compositedBlob) => {
      if (!compositedBlob) return;
      const url = URL.createObjectURL(compositedBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}_custom_bg.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }, 'image/png');
  }, [activeFillColor, originalFile, resultBlob, resultUrl]);

  const resetTool = useCallback(() => {
    cleanupUrls(originalUrl, resultUrl);
    setOriginalFile(null);
    setOriginalUrl(null);
    setResultBlob(null);
    setResultUrl(null);
    setDimensions(null);
    setErrorMessage(null);
    setProgressPct(0);
    setBgMode('transparent');
  }, [cleanupUrls, originalUrl, resultUrl]);

  return (
    <div className="space-y-6">
      {/* Header & Model Controls */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {isAr
              ? 'إزالة خلفية الصور بالذكاء الاصطناعي · ISNet ONNX · PNG شفاف'
              : 'Client-Side AI Background Removal · ISNet ONNX · Transparent PNG'}
          </p>
          <h1 className="font-display text-2xl md:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            AHMED BG-REMOVER
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            {isAr
              ? 'أزل خلفية أي صورة بدقة احترافية داخل متصفحك مع أداة مقارنة تفاعلية وخيارات تصدير متعددة. يدعم اللصق المباشر Ctrl+V.'
              : 'Remove image backgrounds locally in your browser with interactive Before/After comparison and custom fill exports. Supports Ctrl+V paste.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => {
                setModelPrecision('isnet_quint8');
                if (originalFile) processImage(originalFile, 'isnet_quint8', device);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                modelPrecision === 'isnet_quint8'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {isAr ? 'سريع (~40MB)' : 'Fast (~40MB)'}
            </button>
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => {
                setModelPrecision('isnet_fp16');
                if (originalFile) processImage(originalFile, 'isnet_fp16', device);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                modelPrecision === 'isnet_fp16'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {isAr ? 'دقة فائقة (~80MB)' : 'High Precision (~80MB)'}
            </button>
          </div>

          <button
            type="button"
            disabled={isProcessing}
            onClick={() => setDevice((d) => (d === 'gpu' ? 'cpu' : 'gpu'))}
            className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Cpu className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>{device === 'gpu' ? 'WebGPU' : 'WASM CPU'}</span>
          </button>
        </div>
      </div>

      {/* Dropzone */}
      {!originalUrl && !isProcessing && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) processImage(dropped);
          }}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`rounded-xl border border-dashed p-10 md:p-14 text-center cursor-pointer transition-colors ${
            isDragging
              ? 'border-indigo-500 bg-indigo-500/5'
              : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-400 dark:hover:border-indigo-500'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/*"
            className="hidden"
            onChange={(e) => {
              const selected = e.target.files?.[0];
              if (selected) processImage(selected);
              e.target.value = '';
            }}
          />

          <div className="mx-auto w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-100 dark:border-indigo-500/20 flex items-center justify-center mb-4">
            <Upload className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
          </div>

          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isAr
              ? 'اسحب وأفلت الصورة هنا، اختر ملفاً، أو الصقها مباشرة (Ctrl+V)'
              : 'Drag & drop an image, click to browse, or paste (Ctrl+V)'}
          </h2>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2">
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>JPG · PNG · WebP — {isAr ? 'تخزين مؤقت ذكي للنموذج في المتصفح' : 'Smart browser model caching'}</span>
          </p>

          {errorMessage && (
            <div className="mt-5 mx-auto max-w-lg rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300">
              {errorMessage}
            </div>
          )}
        </div>
      )}

      {/* Progress Card */}
      {isProcessing && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 md:p-8 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center shrink-0">
                <ImageIcon className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {originalFile?.name}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-nums">
                  {originalFile ? formatBytes(originalFile.size) : ''} · {modelPrecision}
                </p>
              </div>
            </div>
            <span className="font-mono-nums text-lg font-semibold text-indigo-600 dark:text-indigo-400">
              {progressPct}%
            </span>
          </div>

          <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-indigo-600 dark:bg-indigo-500 transition-[width] duration-200"
              style={{width: `${progressPct}%`}}
            />
          </div>

          <p className="text-xs font-medium text-slate-600 dark:text-slate-300">{progressLabel}</p>
        </div>
      )}

      {/* Interactive Before / After Comparison & Export */}
      {!isProcessing && originalUrl && resultUrl && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Before / After Slider Viewport */}
          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>{isAr ? 'اسحب الخط الفاصل للمقارنة (قبل / بعد)' : 'Drag divider to compare Before / After'}</span>
              {dimensions && (
                <span className="font-mono-nums">
                  {dimensions.width} × {dimensions.height} px
                </span>
              )}
            </div>

            <div
              ref={compareBoxRef}
              dir="ltr"
              onPointerDown={(e) => {
                setIsSliding(true);
                updateSliderFromPointer(e.clientX);
              }}
              className="relative w-full h-[360px] md:h-[460px] rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800 checkerboard-bg select-none cursor-ew-resize touch-none"
              style={activeFillColor ? {backgroundColor: activeFillColor, backgroundImage: 'none'} : undefined}
            >
              {/* After (Cutout) Layer */}
              <img
                src={resultUrl}
                alt="Foreground cutout"
                draggable={false}
                className="absolute inset-0 w-full h-full object-contain pointer-events-none"
              />

              {/* Before (Original) Clipped Layer */}
              <div
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{clipPath: `inset(0 ${100 - sliderPos}% 0 0)`}}
              >
                <img
                  src={originalUrl}
                  alt="Original image"
                  draggable={false}
                  className="w-full h-full object-contain bg-slate-100 dark:bg-slate-950"
                />
              </div>

              {/* Labels */}
              <span className="absolute top-3 left-3 px-2.5 py-1 rounded bg-slate-950/75 text-white text-xs font-medium pointer-events-none">
                {isAr ? 'الأصلية' : 'Before'}
              </span>
              <span className="absolute top-3 right-3 px-2.5 py-1 rounded bg-slate-950/75 text-white text-xs font-medium pointer-events-none">
                {isAr ? 'بدون خلفية' : 'After'}
              </span>

              {/* Divider Line & Handle */}
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,0.45)] pointer-events-none"
                style={{left: `${sliderPos}%`}}
              >
                <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white text-slate-900 border border-slate-300 shadow-md flex items-center justify-center">
                  <MoveHorizontal className="w-4 h-4" />
                </div>
              </div>
            </div>

            {/* Accessible Keyboard Range Control */}
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(sliderPos)}
              onChange={(e) => setSliderPos(Number(e.target.value))}
              aria-label="Before and after slider position"
              className="w-full accent-indigo-600 cursor-pointer"
            />
          </div>

          {/* Export & Background Sidebar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {isAr ? 'خيارات الخلفية والتصدير' : 'Background & Export'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isAr ? 'اختر خلفية شفافة أو لوناً صلباً قبل التحميل' : 'Export transparent PNG or add a solid backdrop'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setBgMode('transparent')}
                className={`p-3 rounded-lg border text-xs font-medium flex items-center gap-2 transition-colors ${
                  bgMode === 'transparent'
                    ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="w-4 h-4 rounded border border-slate-300 checkerboard-bg shrink-0" />
                <span>{isAr ? 'شفاف (PNG)' : 'Transparent'}</span>
              </button>

              <button
                type="button"
                onClick={() => setBgMode('white')}
                className={`p-3 rounded-lg border text-xs font-medium flex items-center gap-2 transition-colors ${
                  bgMode === 'white'
                    ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="w-4 h-4 rounded border border-slate-300 bg-white shrink-0" />
                <span>{isAr ? 'أبيض' : 'White'}</span>
              </button>

              <button
                type="button"
                onClick={() => setBgMode('black')}
                className={`p-3 rounded-lg border text-xs font-medium flex items-center gap-2 transition-colors ${
                  bgMode === 'black'
                    ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="w-4 h-4 rounded border border-slate-600 bg-black shrink-0" />
                <span>{isAr ? 'أسود' : 'Black'}</span>
              </button>

              <button
                type="button"
                onClick={() => setBgMode('custom')}
                className={`p-3 rounded-lg border text-xs font-medium flex items-center gap-2 transition-colors ${
                  bgMode === 'custom'
                    ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span
                  className="w-4 h-4 rounded border border-slate-400 shrink-0"
                  style={{backgroundColor: customColor}}
                />
                <span>{isAr ? 'لون مخصص' : 'Custom'}</span>
              </button>
            </div>

            {bgMode === 'custom' && (
              <div className="flex items-center gap-3 p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <input
                  type="color"
                  value={customColor}
                  onChange={(e) => setCustomColor(e.target.value)}
                  className="w-9 h-9 rounded cursor-pointer border-0 bg-transparent"
                  aria-label="Custom background color"
                />
                <input
                  type="text"
                  value={customColor}
                  onChange={(e) => setCustomColor(e.target.value)}
                  className="flex-1 bg-transparent text-xs font-mono-nums text-slate-900 dark:text-slate-100 focus:outline-none"
                />
              </div>
            )}

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              <button
                type="button"
                onClick={handleDownload}
                className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>{bgMode === 'transparent' ? 'Download PNG' : isAr ? 'تحميل الصورة (PNG)' : 'Download PNG'}</span>
              </button>

              <button
                type="button"
                onClick={resetTool}
                className="w-full py-2.5 px-4 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center justify-center gap-2 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isAr ? 'معالجة صورة جديدة' : 'Process Another Image'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
