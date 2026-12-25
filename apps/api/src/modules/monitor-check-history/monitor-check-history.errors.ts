export class InvalidCheckHistoryQueryError extends Error {
  constructor(readonly field: "from" | "to" | "cursor") {
    super("Invalid monitor check history query.");
    this.name = "InvalidCheckHistoryQueryError";
  }
}
