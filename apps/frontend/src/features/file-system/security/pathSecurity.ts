export class PathSecurity {
  private workspaceRoot: string;
  private protectedDirectories = [
    'c:/windows',
    'c:/program files',
    'c:/program files (x86)',
    'c:/system32',
    'c:/windows/system32',
    'c:/boot',
    'c:/recovery',
  ];

  constructor(workspaceRoot?: string) {
    const defaultRoot =
      typeof process !== 'undefined' && process.env?.NOVA_WORKSPACE_ROOT
        ? process.env.NOVA_WORKSPACE_ROOT
        : 'C:/Projects/Nova-AI';
    this.workspaceRoot = this.normalizePosix(workspaceRoot || defaultRoot).replace(/\/+$/, '');
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  private normalizePosix(p: string): string {
    const slash = p.trim().replace(/\\/g, '/');
    const parts: string[] = [];
    const driveMatch = slash.match(/^([a-zA-Z]:)(\/.*)?$/);
    const prefix = driveMatch ? driveMatch[1].toLowerCase() : '';
    const rest = driveMatch ? (driveMatch[2] || '') : slash;
    for (const seg of rest.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length > 0) parts.pop();
      } else {
        parts.push(seg);
      }
    }
    return prefix ? `${prefix}/${parts.join('/')}` : parts.join('/');
  }

  isWorkspaceRootOrAncestor(targetPath: string): boolean {
    const normalized = this.normalizePosix(
      /^[a-zA-Z]:[\\/]/.test(targetPath) ? targetPath : `${this.workspaceRoot}/${targetPath}`
    ).toLowerCase();
    const rootLower = this.workspaceRoot.toLowerCase();
    if (normalized === rootLower) return true;
    return rootLower.startsWith(`${normalized}/`);
  }

  isSafePath(targetPath: string): { safe: boolean; reason?: string } {
    if (!targetPath || typeof targetPath !== 'string') {
      return { safe: false, reason: 'Invalid path input.' };
    }

    if (targetPath.includes('\0')) {
      return { safe: false, reason: 'Null byte detected in path.' };
    }

    const clean = targetPath.replace(/\\/g, '/').toLowerCase();

    // Check path traversal attempts (including bare '..', '../', '/..', or trailing '/..')
    if (/(^|[\\/])\.\.([\\/]|$)/.test(targetPath) || clean.includes('../') || clean.includes('/..')) {
      return { safe: false, reason: 'Path traversal (..) is strictly forbidden.' };
    }

    // Check UNC path abuse
    if (clean.startsWith('//') || clean.startsWith('\\\\')) {
      return { safe: false, reason: 'UNC network paths are not allowed.' };
    }

    // Check protected OS directories
    for (const protectedDir of this.protectedDirectories) {
      if (clean === protectedDir || clean.startsWith(`${protectedDir}/`)) {
        return { safe: false, reason: `Access to protected Windows system location "${protectedDir}" is denied.` };
      }
    }

    // Check null-byte or shell metacharacters
    if (/[\0*?"<>|]/.test(targetPath.replace(/^[a-zA-Z]:/, ''))) {
      return { safe: false, reason: 'Invalid Windows filename or shell metacharacters detected.' };
    }

    // Enforce workspace root containment
    const resolved = this.normalizePosix(
      /^[a-zA-Z]:[\\/]/.test(targetPath) ? targetPath : `${this.workspaceRoot}/${targetPath}`
    ).toLowerCase();
    const rootLower = this.workspaceRoot.toLowerCase();
    if (resolved !== rootLower && !resolved.startsWith(`${rootLower}/`)) {
      return {
        safe: false,
        reason: `Access Denied: Path "${targetPath}" resolves outside authorized workspace "${this.workspaceRoot}".`,
      };
    }

    return { safe: true };
  }
}
