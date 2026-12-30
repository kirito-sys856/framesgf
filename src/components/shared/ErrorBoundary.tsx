import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: "",
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "An unexpected rendering error occurred.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("FrameVault ErrorBoundary caught an error:", error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: "" });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0B0D10] p-6 text-[#EEF1F5]">
        <div
          role="alert"
          className="w-full max-w-md rounded-xl border border-[#242B35] bg-[#12161B] p-6 shadow-2xl"
        >
          <h1 className="text-lg font-semibold tracking-tight text-[#EEF1F5]">
            Something went wrong
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#9AA4B2]">
            The interface encountered an unexpected error. Your saved local browser storage was not
            cleared.
          </p>
          {this.state.message && (
            <p className="mt-4 rounded-lg border border-[#242B35] bg-[#0B0D10] px-3 py-2 font-mono text-xs text-[#9AA4B2] break-words">
              {this.state.message}
            </p>
          )}
          <div className="mt-6 flex items-center gap-3">
            <button
              type="button"
              onClick={this.handleReset}
              className="flex-1 rounded-lg border border-[#242B35] bg-[#1A2028] px-4 py-2 text-sm font-medium text-[#EEF1F5] transition-colors hover:bg-[#222934]"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 rounded-lg bg-[#EEF1F5] px-4 py-2 text-sm font-medium text-[#0B0D10] transition-opacity hover:opacity-90"
            >
              Reload app
            </button>
          </div>
        </div>
      </div>
    );
  }
}
