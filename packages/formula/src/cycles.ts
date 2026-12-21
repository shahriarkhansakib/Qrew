/**
 * One cycle for every tangle (strongly connected component) of a dependency graph, so that
 * validation can report them all. Iterative, so a 500-deep chain never recurses.
 */
export function findCycles(deps: ReadonlyMap<string, readonly string[]>): string[][] {
  return stronglyConnected(deps)
    .filter((c) => c.length > 1 || deps.get(c[0] as string)?.includes(c[0] as string))
    .map((component) => shortestCycle(deps, component));
}

/** Tarjan's algorithm. */
function stronglyConnected(deps: ReadonlyMap<string, readonly string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const open: string[] = [];
  const isOpen = new Set<string>();
  const components: string[][] = [];
  const lower = (id: string, value: number) => low.set(id, Math.min(low.get(id) as number, value));

  for (const start of deps.keys()) {
    if (index.has(start)) continue;
    const stack: { id: string; next: number }[] = [{ id: start, next: 0 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1] as { id: string; next: number };
      const { id } = frame;
      if (!index.has(id)) {
        low.set(id, index.size);
        index.set(id, index.size);
        open.push(id);
        isOpen.add(id);
      }
      const child = deps.get(id)?.[frame.next++];
      if (child !== undefined) {
        if (!index.has(child)) stack.push({ id: child, next: 0 });
        else if (isOpen.has(child)) lower(id, index.get(child) as number);
        continue;
      }
      stack.pop();
      const parent = stack[stack.length - 1];
      if (parent) lower(parent.id, low.get(id) as number);
      if (low.get(id) !== index.get(id)) continue;
      const component: string[] = [];
      let member: string;
      do {
        member = open.pop() as string;
        isOpen.delete(member);
        component.push(member);
      } while (member !== id);
      components.push(component.reverse());
    }
  }
  return components;
}

/** Breadth-first from the component's first node back to itself; first id repeated at the end. */
function shortestCycle(
  deps: ReadonlyMap<string, readonly string[]>,
  component: readonly string[],
): string[] {
  const start = component[0] as string;
  const members = new Set(component);
  const cameFrom = new Map<string, string>();
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head] as string;
    for (const child of deps.get(id) ?? []) {
      if (child === start) {
        const path = [start];
        for (let at = id; at !== start; at = cameFrom.get(at) as string) path.splice(1, 0, at);
        return [...path, start];
      }
      if (!members.has(child) || cameFrom.has(child)) continue;
      cameFrom.set(child, id);
      queue.push(child);
    }
  }
  return [];
}
