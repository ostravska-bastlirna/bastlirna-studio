import 'server-only';

import { headers } from 'next/headers';
import { forbidden, unauthorized } from 'next/navigation';

import { ACCESS_HEADER, AccessDeniedError, verifyAccess, type Viewer } from './access';

/** Authorization inside pages and route handlers (proxy.ts is only the first gate). */
export const requireViewer = async (): Promise<Viewer> => {
  try {
    return await verifyAccess((await headers()).get(ACCESS_HEADER));
  } catch (error) {
    if (error instanceof AccessDeniedError && error.reason === 'not_organizer') {
      forbidden();
    }

    unauthorized();
  }
};
