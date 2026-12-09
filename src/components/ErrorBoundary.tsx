import React from "react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error("Kroma Studio encountered an unexpected rendering error:", error, errorInfo);
  }

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <main className="error-boundary-shell">
          <div className="error-boundary-card" role="alert">
            <div className="error-boundary-badge">KROMA STUDIO</div>
            <h1>Something went wrong</h1>
            <p>
              The studio ran into an unexpected display error. Reload the studio to recover your workspace.
            </p>
            <button type="button" className="primary error-boundary-btn" onClick={this.handleReload}>
              Reload studio
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
