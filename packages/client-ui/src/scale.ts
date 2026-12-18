// At 110% the application renders at its original, unscaled size.
export const nativeSizePercent = 110;
export const windowZoomFactor = (percent: number) => percent / nativeSizePercent;
export const windowZoomPercent = (factor: number) => Math.round(factor * nativeSizePercent);
