import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ToastProvider, useToast } from "./toast";

afterEach(cleanup);

function Trigger({ tone }: { tone?: "error" | "info" }) {
  const toast = useToast();
  return (
    <button onClick={() => toast.show({ title: "Saved", description: "Board renamed", tone })}>
      go
    </button>
  );
}

describe("Toast", () => {
  it("has a polite aria-live region present before any toast", () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    expect(screen.getByTestId("toast-region")).toHaveAttribute("aria-live", "polite");
  });

  it("announces a toast inside the live region and can dismiss it", () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    const region = screen.getByTestId("toast-region");
    expect(region).toHaveTextContent("Saved");
    expect(region).toHaveTextContent("Board renamed");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(region).not.toHaveTextContent("Saved");
  });

  it("uses an assertive region for errors", () => {
    render(
      <ToastProvider>
        <Trigger tone="error" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    const region = screen.getByTestId("toast-region-assertive");
    expect(region).toHaveAttribute("aria-live", "assertive");
    expect(region).toHaveTextContent("Saved");
  });

  it("keeps error toasts until dismissed", async () => {
    render(
      <ToastProvider durationMs={20}>
        <Trigger tone="error" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByTestId("toast-region-assertive")).toHaveTextContent("Saved");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByTestId("toast-region-assertive")).not.toHaveTextContent("Saved");
  }, 10_000);

  it("auto-dismisses", async () => {
    render(
      <ToastProvider durationMs={30}>
        <Trigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    expect(screen.getByTestId("toast-region")).toHaveTextContent("Saved");
    await waitFor(() => expect(screen.getByTestId("toast-region")).not.toHaveTextContent("Saved"), {
      timeout: 3000,
    });
  }, 10_000);
});
