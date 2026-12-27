export function createRefreshQueue(start: () => void) {
  let active: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let trailing = false;
  let mounted = true;

  function finish() {
    active?.resolve();
    active = undefined;
    trailing = false;
  }

  function run() {
    trailing = false;
    try {
      start();
    } catch (error) {
      finish();
      throw error;
    }
  }

  return {
    request() {
      if (!mounted) return;
      if (active) {
        trailing = true;
        return;
      }
      active = Promise.withResolvers<void>();
      run();
    },
    wait: () => active?.promise ?? Promise.resolve(),
    committed() {
      if (trailing) run();
      else finish();
    },
    mount() {
      mounted = true;
      return () => {
        mounted = false;
        finish();
      };
    },
  };
}
