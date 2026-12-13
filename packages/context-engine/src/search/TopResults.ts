/** Keep only the best candidates, with the worst retained candidate at the root. */
export class TopResults<T> {
  private readonly values: T[] = [];

  constructor(private readonly limit: number, private readonly compare: (a: T, b: T) => number) {}

  /** The current cutoff when the result list is full. */
  public get worst(): T | undefined {
    return this.values.length === this.limit ? this.values[0] : undefined;
  }

  public add(value: T): void {
    const { values, compare } = this;
    if (values.length < this.limit) {
      let index = values.length;
      values.push(value);
      while (index > 0) {
        const parent = Math.floor((index - 1) / 2);
        if (compare(value, values[parent]) <= 0) break;
        values[index] = values[parent];
        index = parent;
      }
      values[index] = value;
      return;
    }

    if (compare(value, values[0]) >= 0) return;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      if (left >= values.length) break;
      const right = left + 1;
      const worse = right < values.length && compare(values[right], values[left]) > 0
        ? right
        : left;
      if (compare(values[worse], value) <= 0) break;
      values[index] = values[worse];
      index = worse;
    }
    values[index] = value;
  }

  /** Return the selected candidates in final ranking order. */
  public finish(): T[] {
    return this.values.sort(this.compare);
  }
}
