import { ImageResponse } from "next/og";

export const alt = "TeamBoard: multi-tenant realtime team boards";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: 80,
        background: "#0b0b0c",
        color: "#ededef",
      }}
    >
      <div style={{ fontSize: 96, fontWeight: 700 }}>TeamBoard</div>
      <div style={{ fontSize: 40, marginTop: 24, color: "#a3a3ad" }}>
        Realtime team boards with roles, audit log and billing
      </div>
      <div style={{ fontSize: 28, marginTop: 48, color: "#a3a3ad" }}>Demo with synthetic data</div>
    </div>,
    size,
  );
}
