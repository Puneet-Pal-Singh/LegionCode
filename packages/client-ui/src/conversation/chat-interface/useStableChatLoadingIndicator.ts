export function useStableChatLoadingIndicator(
  isLoading: boolean,
  hideImmediately = false,
): boolean {
  return isLoading && !hideImmediately;
}
