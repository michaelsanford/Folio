import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import React from "react";
import { App } from "./App";
import { api } from "./services/api";

const applyUpdate = vi.fn();
let updateReady = false;
let setBusy: (busy: boolean) => void = () => {};
let notifyUpdate: () => void = () => {};

vi.mock("./hooks/usePwaUpdate", () => ({
  usePwaUpdate: () => {
    // Lets the test make an update appear after the lock screen is up.
    const [, tick] = React.useState(0);
    notifyUpdate = () => tick((n) => n + 1);
    return { updateReady, updating: false, applyUpdate };
  },
}));

vi.mock("./components/auth/LockScreen", () => ({
  LockScreen: ({ onBusyChange }: { onBusyChange?: (busy: boolean) => void }) => {
    setBusy = onBusyChange ?? (() => {});
    return <div>lock screen</div>;
  },
}));

describe("App update while locked", () => {
  beforeEach(() => {
    localStorage.clear();
    applyUpdate.mockReset();
    updateReady = false;
    vi.spyOn(api.auth, "getStatus").mockResolvedValue({
      authenticated: false,
      auth_required: true,
      auth_mode: "cognito",
      cognito_enabled: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("holds a waiting update while a sign-in is busy, then applies it once idle", async () => {
    const view = render(<App />);
    await view.findByText("lock screen");

    act(() => setBusy(true));
    updateReady = true;
    act(() => notifyUpdate());
    expect(applyUpdate).not.toHaveBeenCalled();

    act(() => setBusy(false));
    expect(applyUpdate).toHaveBeenCalledTimes(1);
  });
});
