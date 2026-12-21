export class MonitorNotFoundError extends Error {
  constructor() {
    super("Monitor not found.");
    this.name = "MonitorNotFoundError";
  }
}
