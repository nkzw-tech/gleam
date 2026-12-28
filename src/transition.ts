// Wait for React and the workspace store to commit before taking the new snapshot.
export function transition(update: () => void, type: 'thread' | 'review') {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  const tx = document.startViewTransition({
    types: [type],
    async update() {
      update();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  });
  void tx.ready.catch(() => {});
}
