// Storybook has no Next.js App Router context, so next/navigation hooks would throw.
// These stubs keep components that use the router renderable in isolation.

export function useRouter() {
  return {
    push: () => undefined,
    replace: () => undefined,
  };
}

export function useSearchParams() {
  return new URLSearchParams();
}
