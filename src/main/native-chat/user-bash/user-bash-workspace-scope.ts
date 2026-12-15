export type UserBashWorkspaceScope = {
  id: string
  path: string
  taskFolderRoot?: string | null
  connectionId: string | null
}

/** Resolves the local workspace root (`taskFolderRoot ?? path`) for one-shot user bash. */
export function resolveUserBashWorkspaceCwd(
  scope: Pick<UserBashWorkspaceScope, 'path' | 'taskFolderRoot' | 'connectionId'>
): string {
  if (scope.connectionId !== null) {
    throw new Error('User bash launch is only supported for local workspaces')
  }
  const cwd = scope.taskFolderRoot ?? scope.path
  if (!cwd.trim()) {
    throw new Error('Workspace has no working directory for user bash launch')
  }
  return cwd
}
