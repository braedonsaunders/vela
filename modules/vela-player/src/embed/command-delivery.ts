/** React may run a command effect again while the same serialized command remains mounted. */
export function commandDelivery() {
  let delivered: { nonce: string; id: string } | undefined;
  return (nonce: string, id: string): boolean => {
    if (delivered?.nonce === nonce && delivered.id === id) return false;
    delivered = { nonce, id };
    return true;
  };
}
