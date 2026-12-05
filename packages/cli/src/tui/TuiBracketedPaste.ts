/** Collects a terminal paste as text, so pasted keys cannot trigger actions. */
export class TuiBracketedPaste {
  private text: string | null = null;

  public reset(): void {
    this.text = null;
  }

  public handle(
    value: string | undefined,
    keyName: string | undefined,
    insert: (text: string) => void,
  ): boolean {
    if (keyName === "paste-start") {
      this.text = "";
      return true;
    }
    if (keyName === "paste-end") {
      const text = this.text;
      this.text = null;
      if (text) insert(text.replace(/\r\n?/g, "\n"));
      return true;
    }
    if (this.text === null) return false;

    if (value)
      this.text += value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
    return true;
  }
}
