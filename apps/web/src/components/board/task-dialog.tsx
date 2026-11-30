export type TaskDialogRequest = { mode: "create"; columnId: string } | { mode: "edit"; taskId: string };

/** Stub no-op. T35 replaces the host and the opener. */
export function openTaskDialog(request: TaskDialogRequest): void {
  void request;
}

export function TaskDialogHost() {
  return null;
}
