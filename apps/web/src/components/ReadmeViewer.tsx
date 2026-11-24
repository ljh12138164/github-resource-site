interface ReadmeViewerProps {
  html: string;
}

export function ReadmeViewer({ html }: ReadmeViewerProps) {
  return <div className="readme-prose" dangerouslySetInnerHTML={{ __html: html }} />;
}
