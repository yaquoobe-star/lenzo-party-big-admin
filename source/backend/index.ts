import {
  router,
  json,
  requireAuth,
  requireAdminEmailAllowlist,
} from '@appdeploy/sdk';
import { secrets } from '@appdeploy/sdk';
import { cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const ADMIN_EMAILS = ['lenzopartyofficial@gmail.com'];
const DATABASE_ID = '(default)';

function safeErrorDetails(error: unknown) {
  const value = error as { name?: unknown; code?: unknown; message?: unknown };
  const rawMessage =
    typeof value?.message === 'string'
      ? value.message
      : 'No error message available.';
  const message = rawMessage
    .replace(
      /-----BEGIN [^-]+-----[\\s\\S]*?-----END [^-]+-----/g,
      '[REDACTED KEY]'
    )
    .replace(
      /(private_key|client_email|privateKey|access_token)\\s*[:=]\\s*[^,;\\s]+/gi,
      '$1=[REDACTED]'
    )
    .slice(0, 240);
  return {
    diagnostic: typeof value?.name === 'string' ? value.name : 'UnknownError',
    diagnosticCode:
      typeof value?.code === 'string' || typeof value?.code === 'number'
        ? String(value.code)
        : null,
    diagnosticMessage: message,
  };
}

async function getAdminFirestore() {
  const raw = await secrets.readSecret('FIREBASE_SERVICE_ACCOUNT_JSON');
  const serviceAccount = JSON.parse(raw) as {
    project_id?: string;
    client_email?: string;
    private_key?: string;
  };
  if (
    !serviceAccount.project_id ||
    !serviceAccount.client_email ||
    !serviceAccount.private_key
  ) {
    throw new Error('Firebase service-account credential is incomplete.');
  }
  const app = getApps().length
    ? getApp()
    : initializeApp({
        credential: cert(serviceAccount as Parameters<typeof cert>[0]),
      });
  return {
    firestore: getFirestore(app, DATABASE_ID),
    projectId: serviceAccount.project_id,
  };
}

function safeUserRecord(id: string, data: Record<string, unknown>) {
  const allowedFields = [
    'displayName',
    'name',
    'fullName',
    'username',
    'userName',
    'handle',
    'uniqueId',
    'uid',
    'userId',
    'avatar',
    'photoURL',
    'photoUrl',
    'profileImage',
    'level',
    'currentLevel',
    'vip',
    'vipLevel',
    'isVerified',
    'verified',
    'blueTick',
    'coins',
    'coinBalance',
    'diamonds',
    'totalEarned',
    'earnedCoins',
    'totalSpent',
    'spentCoins',
    'isLive',
    'liveEnabled',
    'isPartyEnabled',
    'partyEnabled',
    'status',
    'isActive',
    'country',
    'email',
    'phone',
    'phoneNumber',
    'createdAt',
    'createdAtMs',
    'lastSeenAt',
    'lastSeenAtMs',
  ];
  const safe: Record<string, unknown> = {};
  for (const field of allowedFields) {
    const value = data[field];
    if (
      value === null ||
      ['string', 'number', 'boolean'].includes(typeof value)
    ) {
      if (value !== undefined) safe[field] = value;
    } else if (
      value &&
      typeof value === 'object' &&
      'toDate' in value &&
      typeof (value as { toDate?: unknown }).toDate === 'function'
    ) {
      safe[field] = (value as { toDate: () => Date }).toDate().toISOString();
    }
  }
  return { id, ...safe, _fieldNames: Object.keys(data).sort() };
}

const FIELD_ALIASES: Record<string, string[]> = {
  name: ['displayName', 'name', 'fullName'],
  username: ['username', 'userName', 'handle'],
  email: ['email', 'emailAddress'],
  phone: ['phoneNumber', 'phone', 'mobile'],
  level: ['level', 'currentLevel'],
  vip: ['vip', 'vipLevel'],
  verified: ['isVerified', 'verified', 'blueTick'],
  coins: ['coins', 'coinBalance', 'diamonds'],
  party: ['isPartyEnabled', 'partyEnabled'],
  live: ['liveEnabled', 'isLive'],
};

export const handler = router({
  'GET /api/admin/firebase-status': [
    requireAuth(),
    requireAdminEmailAllowlist(ADMIN_EMAILS),
    async () => {
      try {
        const { firestore, projectId } = await getAdminFirestore();
        const collections = await firestore.listCollections();
        return json({
          ok: true,
          firebase: {
            connected: true,
            projectId,
            databaseId: DATABASE_ID,
            collectionCount: collections.length,
          },
        });
      } catch (error) {
        const details = safeErrorDetails(error);
        console.error('Firebase status check failed:', details);
        return json(
          {
            ok: false,
            firebase: { connected: false },
            error: 'firebase_connection_failed',
            ...details,
          },
          503
        );
      }
    },
  ],
  'GET /api/admin/users': [
    requireAuth(),
    requireAdminEmailAllowlist(ADMIN_EMAILS),
    async ({ query }) => {
      try {
        const { firestore, projectId } = await getAdminFirestore();
        const requestedLimit = Number(query.limit || 25);
        const limit = Number.isFinite(requestedLimit)
          ? Math.min(50, Math.max(1, Math.floor(requestedLimit)))
          : 25;
        const collection = firestore.collection('users');
        const [snapshot, countSnapshot] = await Promise.all([
          collection.limit(limit).get(),
          collection.count().get(),
        ]);
        const users = snapshot.docs.map(document =>
          safeUserRecord(
            document.id,
            document.data() as Record<string, unknown>
          )
        );
        return json({
          ok: true,
          collection: 'users',
          projectId,
          count: users.length,
          totalCount: countSnapshot.data().count,
          users,
          nextCursor:
            snapshot.docs.length === limit
              ? snapshot.docs[snapshot.docs.length - 1].id
              : null,
        });
      } catch (error) {
        const details = safeErrorDetails(error);
        console.error('Firestore users read failed:', details);
        return json(
          {
            ok: false,
            error: 'users_read_failed',
            ...details,
            message: 'Could not read the Lenzo Party Live users collection.',
          },
          503
        );
      }
    },
  ],
  'PUT /api/admin/users/:id': [
    requireAuth(),
    requireAdminEmailAllowlist(ADMIN_EMAILS),
    async ({ params, body }) => {
      try {
        const { firestore } = await getAdminFirestore();
        const patch = (body && typeof body === 'object' ? body : {}) as Record<
          string,
          unknown
        >;
        const allowed = [
          'name',
          'username',
          'email',
          'phone',
          'level',
          'vip',
          'verified',
          'coins',
          'party',
          'live',
          'status',
        ];
        const keys = Object.keys(patch).filter(key => allowed.includes(key));
        if (!keys.length)
          return json({ ok: false, error: 'no_valid_fields' }, 400);
        const ref = firestore.collection('users').doc(params.id);
        const snapshot = await ref.get();
        if (!snapshot.exists)
          return json({ ok: false, error: 'user_not_found' }, 404);
        const existing = snapshot.data() as Record<string, unknown>;
        const update: Record<string, unknown> = {};
        const fieldNames = Object.keys(existing);
        for (const key of keys) {
          if (key === 'status') {
            if (fieldNames.includes('status')) update.status = patch.status;
            if (fieldNames.includes('isActive'))
              update.isActive = patch.status === 'Active';
            continue;
          }
          const target = (FIELD_ALIASES[key] || []).find(field =>
            fieldNames.includes(field)
          );
          if (!target) continue;
          const value = patch[key];
          if (['level', 'vip', 'coins'].includes(key)) {
            const number = Number(value);
            if (!Number.isFinite(number) || number < 0)
              return json(
                { ok: false, error: 'invalid_numeric_value', field: key },
                400
              );
            update[target] = Math.floor(number);
          } else if (['verified', 'party', 'live'].includes(key)) {
            if (typeof value !== 'boolean')
              return json(
                { ok: false, error: 'invalid_boolean_value', field: key },
                400
              );
            update[target] = value;
          } else if (['name', 'username', 'email', 'phone'].includes(key)) {
            if (typeof value !== 'string' || value.length > 160)
              return json(
                { ok: false, error: 'invalid_text_value', field: key },
                400
              );
            update[target] = value.trim();
          }
        }
        if (Object.keys(update).length === 0) {
          return json(
            {
              ok: false,
              error: 'fields_not_found_in_existing_user_schema',
              availableFields: fieldNames,
            },
            409
          );
        }
        await ref.update(update);
        const updated = await ref.get();
        return json({
          ok: true,
          user: safeUserRecord(
            updated.id,
            updated.data() as Record<string, unknown>
          ),
          updatedFields: Object.keys(update),
        });
      } catch (error) {
        const details = safeErrorDetails(error);
        console.error('Firestore user update failed:', details);
        return json(
          { ok: false, error: 'user_update_failed', ...details },
          503
        );
      }
    },
  ],
});
