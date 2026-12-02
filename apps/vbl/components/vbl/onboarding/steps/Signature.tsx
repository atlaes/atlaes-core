'use client';

import React, { useRef, useState, useCallback, useEffect } from 'react';
import { ArrowRight, Undo2, Redo2, Trash2, Loader2 } from 'lucide-react';
import { useOnboarding } from '@/contexts/OnboardingContext';
import type { OnboardingVariant } from '@/components/vbl/onboarding/onboarding-variant';
import {
  uploadSignature as uploadSignatureApi,
  attachSignatureToClaim,
} from '@/lib/onboarding-api';
import { canvasHasInk } from '@/lib/signature-image';

interface SignatureProps {
  onNext: () => void | boolean | Promise<void | boolean>;
  variant?: OnboardingVariant;
}

// Drawn signature only (client decision on the QA board, 2026-11-12, Figma
// 2346-32756): the "Upload signature image" option is gone. A qualified
// electronic signature may follow later.
export const Signature: React.FC<SignatureProps> = ({
  onNext,
  variant = 'default',
}) => {
  const { data, updateData, updateSignature } = useOnboarding();
  const [isDrawing, setIsDrawing] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const contextRef = useRef<CanvasRenderingContext2D | null>(null);
  const latestCanvasDataRef = useRef<string | undefined>(
    data.signature.signatureType === 'draw'
      ? data.signature.signatureData
      : undefined
  );
  const isMountedRef = useRef(true);
  const isMutationLockedRef = useRef(false);
  const canvasMutationGenerationRef = useRef(0);
  const pendingResizeRef = useRef(false);
  const resizeCanvasRef = useRef<(() => void) | null>(null);

  const invalidateCanvasMutations = useCallback(() => {
    canvasMutationGenerationRef.current += 1;
    return canvasMutationGenerationRef.current;
  }, []);

  const canApplyCanvasMutation = useCallback(
    (generation: number, context: CanvasRenderingContext2D) =>
      isMountedRef.current &&
      !isMutationLockedRef.current &&
      canvasMutationGenerationRef.current === generation &&
      contextRef.current === context,
    []
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      pendingResizeRef.current = false;
      resizeCanvasRef.current = null;
      invalidateCanvasMutations();
    };
  }, [invalidateCanvasMutations]);

  // Initialization follows the saved data. Resize only the backing store:
  // Tailwind's `w-full` remains the CSS width at every viewport size.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (
      data.signature.signatureType === 'draw' &&
      data.signature.signatureData
    ) {
      latestCanvasDataRef.current = data.signature.signatureData;
    }

    let disposed = false;
    const resizeCanvas = () => {
      if (isMutationLockedRef.current) {
        pendingResizeRef.current = true;
        return;
      }

      const cssWidth = canvas.clientWidth;
      const cssHeight = canvas.clientHeight;
      if (!cssWidth || !cssHeight) return;

      const dpr = window.devicePixelRatio || 1;
      const width = Math.round(cssWidth * dpr);
      const height = Math.round(cssHeight * dpr);
      if (canvas.width === width && canvas.height === height) {
        const context = canvas.getContext('2d');
        if (!context) return;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        context.lineCap = 'round';
        context.strokeStyle = '#163300';
        context.lineWidth = 2;
        contextRef.current = context;
        return;
      }

      const previousData =
        latestCanvasDataRef.current ||
        (canvas.width && canvas.height ? canvas.toDataURL() : undefined);
      canvas.width = width;
      canvas.height = height;

      const context = canvas.getContext('2d');
      if (!context) return;

      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.lineCap = 'round';
      context.strokeStyle = '#163300';
      context.lineWidth = 2;
      contextRef.current = context;

      if (!previousData) return;
      const img = new Image();
      // Every restoration gets a new token. A later resize, Undo, or Redo
      // invalidates this image before its async onload can redraw stale pixels.
      const generation = invalidateCanvasMutations();
      img.onload = () => {
        if (disposed || !canApplyCanvasMutation(generation, context)) return;
        context.drawImage(img, 0, 0, cssWidth, cssHeight);
      };
      img.src = previousData;
    };

    resizeCanvasRef.current = resizeCanvas;
    resizeCanvas();
    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(canvas.parentElement || canvas);
    window.addEventListener('resize', resizeCanvas);

    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener('resize', resizeCanvas);
      if (resizeCanvasRef.current === resizeCanvas) {
        resizeCanvasRef.current = null;
      }
      if (contextRef.current) contextRef.current = null;
    };
  }, [
    data.signature.signatureData,
    data.signature.signatureType,
    canApplyCanvasMutation,
    invalidateCanvasMutations,
  ]);

  const saveToHistory = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dataUrl = canvas.toDataURL();
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(dataUrl);
    setHistory(newHistory);
    setHistoryIndex(newHistory.length - 1);
  }, [history, historyIndex]);

  const startDrawing = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      if (isUploading || isMutationLockedRef.current) return;

      const context = contextRef.current;
      if (!context) return;

      const canvas = canvasRef.current;
      if (!canvas) return;

      const rect = canvas.getBoundingClientRect();
      let clientX: number, clientY: number;

      if ('touches' in e) {
        clientX = e.touches[0].clientX;
        clientY = e.touches[0].clientY;
      } else {
        clientX = e.clientX;
        clientY = e.clientY;
      }

      context.beginPath();
      context.moveTo(clientX - rect.left, clientY - rect.top);
      setIsDrawing(true);
    },
    [isUploading]
  );

  const draw = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      if (isUploading || isMutationLockedRef.current || !isDrawing) return;

      const context = contextRef.current;
      if (!context) return;

      const canvas = canvasRef.current;
      if (!canvas) return;

      const rect = canvas.getBoundingClientRect();
      let clientX: number, clientY: number;

      if ('touches' in e) {
        clientX = e.touches[0].clientX;
        clientY = e.touches[0].clientY;
        e.preventDefault(); // Prevent scrolling while drawing
      } else {
        clientX = e.clientX;
        clientY = e.clientY;
      }

      context.lineTo(clientX - rect.left, clientY - rect.top);
      context.stroke();
    },
    [isDrawing, isUploading]
  );

  const stopDrawing = useCallback(() => {
    if (!isUploading && !isMutationLockedRef.current && isDrawing) {
      const context = contextRef.current;
      if (context) {
        context.closePath();
      }
      setIsDrawing(false);

      const canvas = canvasRef.current;
      if (!canvas) return;

      // A click without movement still ends here (mouseup/touchend) but
      // leaves no ink: an empty canvas is not a signature.
      if (!canvasHasInk(canvas)) {
        latestCanvasDataRef.current = undefined;
        updateSignature({ signatureData: undefined, signatureType: 'draw' });
        updateData({ signatureId: undefined });
        return;
      }

      saveToHistory();

      // Save to context. Client #15: clearing signatureId here ensures the
      // modified drawing is re-uploaded on the next Continue, instead of
      // attaching the stale (possibly invalidated) server-side ID.
      const signatureData = canvas.toDataURL();
      latestCanvasDataRef.current = signatureData;
      updateSignature({
        signatureData,
        signatureType: 'draw',
      });
      updateData({ signatureId: undefined });
    }
  }, [isDrawing, isUploading, saveToHistory, updateSignature, updateData]);

  // Client #15: every mutation to the drawn signature must invalidate the
  // cached server-side signatureId. Otherwise, if the user uploaded once,
  // then undid/redid/cleared, a second Continue would attach the stale
  // (already consumed) ID to the claim and trigger an "Invalid Token" error.
  //
  // Item 21 follow-up: this clearing was necessary but not sufficient — the
  // "Invalid token" error client #15 was trying to prevent kept recurring on
  // delete + re-enter because of a separate, unrelated bug in the axios
  // token-refresh interceptor (apps/vbl/lib/api.ts) that could corrupt the
  // stored access token the first time it silently refreshed (which tends to
  // happen around this last onboarding step, since the 15-minute access
  // token has often expired by the time the user reaches Signature). Once
  // corrupted, every request — including the retry after delete + re-enter —
  // failed JWT verification with the same generic "Invalid token" message,
  // regardless of whether signatureId was stale or fresh. See lib/api.ts for
  // the fix.
  const handleUndo = useCallback(() => {
    if (isUploading || isMutationLockedRef.current) return;

    if (historyIndex <= 0) {
      // Clear canvas
      const canvas = canvasRef.current;
      const context = contextRef.current;
      if (canvas && context) {
        context.clearRect(0, 0, canvas.width, canvas.height);
        latestCanvasDataRef.current = undefined;
        updateSignature({ signatureData: undefined });
        updateData({ signatureId: undefined });
      }
      setHistoryIndex(-1);
      return;
    }

    const canvas = canvasRef.current;
    const context = contextRef.current;
    if (!canvas || !context) return;

    const img = new Image();
    const generation = invalidateCanvasMutations();
    img.onload = () => {
      if (!canApplyCanvasMutation(generation, context)) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(img, 0, 0, canvas.offsetWidth, canvas.offsetHeight);
      const signatureData = history[historyIndex - 1];
      latestCanvasDataRef.current = signatureData;
      updateSignature({ signatureData });
      updateData({ signatureId: undefined });
    };
    img.src = history[historyIndex - 1];
    setHistoryIndex(historyIndex - 1);
  }, [
    canApplyCanvasMutation,
    history,
    historyIndex,
    invalidateCanvasMutations,
    isUploading,
    updateSignature,
    updateData,
  ]);

  const handleRedo = useCallback(() => {
    if (isUploading || isMutationLockedRef.current) return;

    if (historyIndex >= history.length - 1) return;

    const canvas = canvasRef.current;
    const context = contextRef.current;
    if (!canvas || !context) return;

    const img = new Image();
    const generation = invalidateCanvasMutations();
    img.onload = () => {
      if (!canApplyCanvasMutation(generation, context)) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(img, 0, 0, canvas.offsetWidth, canvas.offsetHeight);
      const signatureData = history[historyIndex + 1];
      latestCanvasDataRef.current = signatureData;
      updateSignature({ signatureData });
      updateData({ signatureId: undefined });
    };
    img.src = history[historyIndex + 1];
    setHistoryIndex(historyIndex + 1);
  }, [
    canApplyCanvasMutation,
    history,
    historyIndex,
    invalidateCanvasMutations,
    isUploading,
    updateSignature,
    updateData,
  ]);

  const handleClear = useCallback(() => {
    if (isUploading || isMutationLockedRef.current) return;

    const canvas = canvasRef.current;
    const context = contextRef.current;
    if (!canvas || !context) return;

    invalidateCanvasMutations();
    context.clearRect(0, 0, canvas.width, canvas.height);
    setHistory([]);
    setHistoryIndex(-1);
    latestCanvasDataRef.current = undefined;
    updateSignature({ signatureData: undefined, signatureType: 'draw' });
    updateData({ signatureId: undefined });
  }, [invalidateCanvasMutations, isUploading, updateSignature, updateData]);

  const handleLegalConfirmation = useCallback(
    (legalConfirmed: boolean) => {
      if (isUploading || isMutationLockedRef.current) return;
      updateSignature({ legalConfirmed });
    },
    [isUploading, updateSignature]
  );

  const handleContinue = useCallback(async () => {
    if (isUploading || isMutationLockedRef.current) return;

    const sigData =
      data.signature.signatureType === 'draw'
        ? data.signature.signatureData
        : undefined;
    if (!sigData) return;

    // The canvas decides whether the user actually signed. A blank canvas
    // (click without movement, or cleared) never gets uploaded.
    const canvas = canvasRef.current;
    if (canvas && !canvasHasInk(canvas)) {
      setUploadError('Please draw your signature before continuing.');
      return;
    }

    // React state updates are asynchronous. Lock and invalidate callback
    // generations synchronously so an Image.onload already in flight cannot
    // redraw or replace this exact payload while it is attaching/submitting.
    isMutationLockedRef.current = true;
    invalidateCanvasMutations();
    setIsUploading(true);
    setUploadError(null);

    // If signature was already uploaded (e.g., retry after attach failure), reuse the ID
    let signatureId = data.signatureId;
    let completedSuccessfully = false;

    try {
      if (!signatureId) {
        const result = await uploadSignatureApi(sigData);
        signatureId = result.signature.id;
        updateData({ signatureId });
      }

      if (data.claimId) {
        await attachSignatureToClaim(data.claimId, signatureId);
      }
      // saveAndAdvance in GetStartedOnboardingFlow.tsx (this screen's
      // onNext) used to call attachSignatureToClaim a second time for the
      // 'signature' sub-step. That call was dead code in practice (its
      // closure always saw a stale, not-yet-committed data.signatureId and
      // skipped), so it was removed as cleanup, not because it caused the
      // "Invalid token" bug (item 21) — see lib/api.ts for the actual root
      // cause (the token-refresh interceptor read the wrong response
      // property and stored the literal string "undefined" as the access
      // token, so every request after the first silent refresh — including
      // this one on a delete + re-enter retry — failed JWT verification).
      // Void remains the legacy successful result for ordinary substep
      // callers. Terminal coordinators return false when their submit path
      // intentionally remains on Signature so this component can unlock.
      const completionResult = await onNext();
      completedSuccessfully = completionResult !== false;
    } catch (err: any) {
      console.error('Signature upload error:', err);
      const detail = err?.response?.data?.error || err?.message || '';
      setUploadError(
        `Failed to save signature${detail ? `: ${detail}` : ''}. Please try again.`
      );
    } finally {
      isMutationLockedRef.current = false;
      setIsUploading(false);
      if (
        !completedSuccessfully &&
        isMountedRef.current &&
        pendingResizeRef.current
      ) {
        pendingResizeRef.current = false;
        resizeCanvasRef.current?.();
      }
    }
  }, [
    data.claimId,
    data.signatureId,
    data.signature.signatureData,
    data.signature.signatureType,
    isUploading,
    invalidateCanvasMutations,
    updateData,
    onNext,
  ]);

  const hasActiveSignature =
    data.signature.signatureType === 'draw' && !!data.signature.signatureData;
  const canProceed = hasActiveSignature && data.signature.legalConfirmed;

  return (
    <div
      className={
        variant === 'calculator' ? 'mx-auto max-w-[760px]' : 'max-w-lg mx-auto'
      }
    >
      <h2 className="text-2xl font-bold text-center text-gray-900 mb-2">
        Add your signature
      </h2>
      <div className="w-16 h-0.5 bg-gray-200 mx-auto mb-2" />
      {/* QA board 2987:649 / Figma 2346-11141 copy for the Figma layout. */}
      <p className="text-gray-600 text-center mb-8">
        {variant === 'calculator'
          ? 'Your signature will be used to sign your refund application and a limited power of attorney authorizing CompanyPension to receive correspondence and communicate with your pension institution for this refund process.'
          : 'Your signature will be used to sign your refund request and authorize CompanyPension to receive correspondence from the pension provider for this process.'}
      </p>

      <>
        <div
          className="relative border-2 border-dashed border-gray-300 rounded-xl overflow-hidden bg-white"
          style={{ touchAction: 'none' }}
        >
          <canvas
            ref={canvasRef}
            onMouseDown={startDrawing}
            onMouseMove={draw}
            onMouseUp={stopDrawing}
            onMouseLeave={stopDrawing}
            onTouchStart={startDrawing}
            onTouchMove={draw}
            onTouchEnd={stopDrawing}
            aria-disabled={isUploading}
            className={`w-full cursor-crosshair${
              variant === 'calculator' ? ' h-[300px]' : ''
            }${isUploading ? ' pointer-events-none opacity-50' : ''}`}
            style={variant === 'calculator' ? undefined : { height: '200px' }}
          />
          {!data.signature.signatureData && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <p className="text-gray-400">Draw your signature here</p>
            </div>
          )}
        </div>

        {/* Drawing Controls */}
        <div className="flex justify-center gap-3 mt-4">
          <button
            onClick={handleUndo}
            disabled={isUploading || historyIndex < 0}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Undo2 className="w-4 h-4" />
            Undo
          </button>
          <button
            onClick={handleRedo}
            disabled={isUploading || historyIndex >= history.length - 1}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Redo2 className="w-4 h-4" />
            Redo
          </button>
          <button
            onClick={handleClear}
            disabled={isUploading}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Trash2 className="w-4 h-4" />
            Clear
          </button>
        </div>
      </>

      {/* Save Error */}
      {uploadError && (
        <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          {uploadError}
        </div>
      )}

      <label
        className={`mt-6 flex items-start gap-3 ${
          isUploading ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
        }`}
      >
        <input
          type="checkbox"
          checked={data.signature.legalConfirmed}
          disabled={isUploading}
          onChange={(e) => handleLegalConfirmation(e.target.checked)}
          className="mt-1 h-4 w-4 rounded border-gray-300 text-[#9FE870] focus:ring-[#9FE870]"
        />
        {variant === 'calculator' ? (
          <span className="text-base leading-[1.17] text-[#454846]">
            I confirm that this is my signature and authorize CompanyPension to
            use it for these purposes.
          </span>
        ) : (
          <span className="text-sm text-gray-700">
            I confirm that this is my legal signature.
          </span>
        )}
      </label>

      {/* Continue Button */}
      <button
        onClick={handleContinue}
        disabled={!canProceed || isUploading}
        className={`${
          variant === 'calculator'
            ? // Figma 2346-11141: 399px x 48px, 5px radius, 16px label.
              'mx-auto mt-10 flex h-12 w-full max-w-[399px] items-center justify-center gap-2 rounded-[5px] px-6 text-base font-semibold transition-colors'
            : 'w-full mt-8 py-4 px-6 font-semibold rounded-lg flex items-center justify-center gap-2 transition-colors'
        } ${
          canProceed && !isUploading
            ? 'bg-[#9FE870] text-[#163300] hover:bg-[#8AD860]'
            : 'bg-gray-200 text-gray-500 cursor-not-allowed'
        }`}
      >
        {isUploading ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            Uploading...
          </>
        ) : (
          <>
            Continue
            <ArrowRight className="w-4 h-4" />
          </>
        )}
      </button>
    </div>
  );
};

export default Signature;
