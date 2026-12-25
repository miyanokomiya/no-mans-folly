import { isRemoteMcpAvailable } from "../composables/realtime/remoteMcp";
import { LocalMcpPanel } from "./LocalMcpPanel";
import { RemoteMcpPanel } from "./RemoteMcpPanel";

export const McpPanel: React.FC = () => {
  return (
    <div>
      <div className="flex flex-col gap-1">
        <p className="text-xl font-bold text-red-500">!Experimental!</p>
        {isRemoteMcpAvailable() ? (
          <>
            <RemoteMcpPanel />
            <hr className="my-2" />
          </>
        ) : undefined}
        <LocalMcpPanel />
      </div>
    </div>
  );
};
