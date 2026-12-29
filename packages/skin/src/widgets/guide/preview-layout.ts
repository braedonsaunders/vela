import { guideBand, guideHeaderHeight, rowHeight } from './geometry';
import { guidePreviewSpace, GUIDE_PREVIEW_GAP, phonePreviewHeight, touchGuidePicture, touchGuidePictureWidthLimit,
  TOUCH_GUIDE_RULER, TOUCH_GUIDE_TOOLBAR, TOUCH_GUIDE_TOOLBAR_GAP } from './phone-layout';

export const PHONE_PREVIEW_HEIGHT = 92;

interface GuideHeaderLayout {
  width: number;
  height: number;
  side: number;
  topBefore: number;
  reclaimed: number;
  pageY: number;
  pageHeight: number;
  bottom: number;
  groupHeight: number;
  contentHeight: number;
  requiredCopy: number;
  hasProgramme: boolean;
  touchHeader: boolean;
  tvHeader: boolean;
  phone: boolean;
  sidebar: boolean;
  landscape: boolean;
  cinematic: boolean;
  previewWidth: number;
  sideways?: boolean;
}

export function guideHeaderLayout({ width, height, side, topBefore, reclaimed, pageY, pageHeight, bottom,
  groupHeight, contentHeight, requiredCopy, hasProgramme, touchHeader, tvHeader, phone, sidebar, landscape,
  cinematic, previewWidth, sideways }: GuideHeaderLayout) {
  const small = width < 640;
  const band = guideBand(width, height, topBefore, side);
  if (sideways) return { band, fitCopy: false, headerBefore: 0, headerHeight: 0, tileHeight: 0 };
  const fitCopy = !touchHeader && !tvHeader && !phone && cinematic && !landscape && !band.stacked && hasProgramme;
  const contentWidth = width - 2 * side;
  let header: number, pictureBottom: number, maxPicture: number;
  if (touchHeader) {
    const chrome = topBefore + TOUCH_GUIDE_TOOLBAR + TOUCH_GUIDE_TOOLBAR_GAP + TOUCH_GUIDE_RULER + 1 + groupHeight;
    // Preserve the former copy padding in the budget even though the copy now starts at the top.
    header = touchGuidePicture(contentHeight + 2, contentWidth, pageHeight - bottom - chrome,
      rowHeight(true), Math.floor(height * 0.38) - pageY - chrome).header;
    pictureBottom = header;
    maxPicture = touchGuidePictureWidthLimit(contentWidth);
  } else if (tvHeader) {
    header = contentHeight + 4;
    pictureBottom = header;
    maxPicture = contentWidth * 0.48 * 9 / 16;
  } else if (sidebar) {
    header = pictureBottom = maxPicture = Math.floor((previewWidth - 16) * 9 / 16);
  } else if (phone) {
    header = PHONE_PREVIEW_HEIGHT;
    pictureBottom = (header + phonePreviewHeight(width, side)) / 2;
    maxPicture = phonePreviewHeight(width, side, Infinity, GUIDE_PREVIEW_GAP);
  } else {
    header = cinematic ? fitCopy ? guideHeaderHeight(band.height, requiredCopy, small ? 12 : 8) : band.height
      : small ? 196 : 60 + Math.round(Math.min(168, Math.max(128, height * 0.16)) * 0.7);
    pictureBottom = cinematic ? band.pictureHeight + (band.stacked ? 0 : band.gap) : header - (small ? 12 : 8);
    maxPicture = contentWidth * (band.stacked ? 1 : 0.46) * 9 / 16;
  }
  const fitted = guidePreviewSpace(header, pictureBottom, reclaimed, maxPicture);
  return { band, fitCopy, headerBefore: header, headerHeight: fitted.height, tileHeight: fitted.picture };
}
