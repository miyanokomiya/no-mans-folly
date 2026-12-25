import { LocalMcpPanel } from "./LocalMcpPanel";

export const McpPanel: React.FC = () => {
  return (
    <div>
      <div className="flex flex-col gap-1">
        <p className="text-xl font-bold text-red-500">!Experimental!</p>
        <LocalMcpPanel />
      </div>
    </div>
  );
};
