import React from "react";
import { readStorage } from "../utils/storage";

const LANG_KEY = "codexx.lang";
const THEME_KEY = "codexx.theme";

type AppErrorBoundaryProps = {
  children: React.ReactNode;
};

type AppErrorBoundaryState = {
  hasError: boolean;
  message: string;
};

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  render() {
    if (this.state.hasError) {
      const isZh = readStorage(LANG_KEY) !== "en";
      const isDark = readStorage(THEME_KEY) === "dark";
      return (
        <div
          style={{
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 32,
            background: isDark ? "#12151c" : "#f7f8fa",
            color: isDark ? "#e5e7eb" : "#1f2329",
            fontFamily: "system-ui, -apple-system, sans-serif",
          }}
        >
          <div style={{ maxWidth: 520, width: "100%" }}>
            <h2 style={{ margin: "0 0 12px", fontSize: 20 }}>
              {isZh ? "界面发生意外错误" : "Something went wrong"}
            </h2>
            <p style={{ margin: "0 0 20px", opacity: 0.8, lineHeight: 1.5, wordBreak: "break-word" }}>
              {this.state.message
                || (isZh
                  ? "请重新加载界面，你的配置文件不会被改动。"
                  : "Reload the interface. Your configuration files were not modified.")}
            </p>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                onClick={() => window.location.reload()}
                style={{
                  padding: "8px 16px",
                  borderRadius: 8,
                  border: "none",
                  background: "#2563eb",
                  color: "#ffffff",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {isZh ? "重新加载" : "Reload"}
              </button>
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: "" })}
                style={{
                  padding: "8px 16px",
                  borderRadius: 8,
                  border: `1px solid ${isDark ? "#334155" : "#d0d7de"}`,
                  background: "transparent",
                  color: "inherit",
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                {isZh ? "尝试恢复" : "Try again"}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
