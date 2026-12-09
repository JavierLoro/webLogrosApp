export function Skeleton({ className="" }: {className?:string}) { return <div aria-hidden="true" className={`animate-pulse motion-reduce:animate-none rounded-lg bg-paper-deep/70 ${className}`}/>; }
