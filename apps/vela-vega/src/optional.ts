// Expo and device-specific native integrations used behind capability checks by the shared app.
export default { expoConfig: null };
export const requireOptionalNativeModule = () => null;
export const requireNativeModule = () => { throw new Error('This native module is unavailable on Vega'); };
export const requireNativeViewManager = () => () => null;
export const GuideRowDrawing = undefined;
export const NativePlayerControls = undefined;
export const GuideSurface = undefined;
export const NativeSearchView = undefined;
export const resultsFocus = () => {};
export const nativeAudioBridge = () => null;
export const NativeControlsButton = undefined;
export const NativeControlsLayer = undefined;
export const NativeControlsVolume = undefined;
export const nativeCollections = undefined;
