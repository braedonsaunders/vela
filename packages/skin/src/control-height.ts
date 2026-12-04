/** A control's normal height is its minimum. Its text and vertical padding set the rest. */
export function controlHeight(height: number, paddingVertical = 5) {
  return { minHeight: height, paddingVertical };
}

export function controlHeightRows(height: string, padding = '5px') {
  return { 'min-height': height, 'padding-top': padding, 'padding-bottom': padding };
}
