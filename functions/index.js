const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");

initializeApp();
const auth = getAuth();
const db = getFirestore();
const businessIds = new Set(["kasieyatama", "kims_palor", "shaw_trading", "mobile_phone", "softdrinks"]);

async function requireAdmin(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in is required.");
  const snapshot = await db.doc(`users/${request.auth.uid}`).get();
  const profile = snapshot.data();
  if (!snapshot.exists || profile?.active !== true || profile?.role !== "ADMIN") {
    throw new HttpsError("permission-denied", "Administrator access is required.");
  }
  return profile;
}

async function requireBusinessAccess(request, businessId) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in is required.");
  const snapshot = await db.doc(`users/${request.auth.uid}`).get();
  const profile = snapshot.data();
  if (!snapshot.exists || profile?.active !== true) {
    throw new HttpsError("permission-denied", "An active account is required.");
  }
  const assignedBusinesses = Array.isArray(profile.businesses)
    ? profile.businesses
    : typeof profile.businesses === "string"
      ? profile.businesses.split(/[,[\]"\s]+/).filter(Boolean)
      : [];
  if (profile.role !== "ADMIN"
    && (profile.role !== "STAFF" || !assignedBusinesses.includes(businessId))) {
    throw new HttpsError("permission-denied", "You do not have access to this business.");
  }
  return { isAdmin: profile.role === "ADMIN", assignedBusinesses };
}

function validateStaff(payload, isNew) {
  if (!payload || typeof payload !== "object") throw new HttpsError("invalid-argument", "Staff details are required.");
  const role = payload.role;
  const businesses = Array.isArray(payload.businesses) ? [...new Set(payload.businesses)] : [];
  if (!["ADMIN", "STAFF"].includes(role)) throw new HttpsError("invalid-argument", "Role is invalid.");
  if (businesses.some(id => !businessIds.has(id))) throw new HttpsError("invalid-argument", "One or more businesses are invalid.");
  if (role === "STAFF" && businesses.length === 0) throw new HttpsError("invalid-argument", "Assign at least one business to staff.");
  if (typeof payload.displayName !== "string" || payload.displayName.trim().length < 2 || payload.displayName.length > 100) {
    throw new HttpsError("invalid-argument", "A valid display name is required.");
  }
  if (isNew) {
    if (typeof payload.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
      throw new HttpsError("invalid-argument", "A valid email is required.");
    }
    if (typeof payload.password !== "string" || payload.password.length < 8 || payload.password.length > 128) {
      throw new HttpsError("invalid-argument", "Temporary password must be between 8 and 128 characters.");
    }
  }
  return { role, businesses, displayName: payload.displayName.trim() };
}

async function writeAudit({ actorUid, actorEmail, action, businessId = null, recordId = null, details = "" }) {
  await db.collection("activity_logs").add({
    actorUid, actorEmail: actorEmail || "", action, businessId, recordId, details,
    createdAt: FieldValue.serverTimestamp()
  });
}

exports.createStaff = onCall(async request => {
  await requireAdmin(request);
  const values = validateStaff(request.data, true);
  let user;
  try {
    user = await auth.createUser({
      email: request.data.email.trim().toLowerCase(),
      password: request.data.password,
      displayName: values.displayName,
      disabled: false
    });
    await db.doc(`users/${user.uid}`).set({
      email: user.email,
      displayName: values.displayName,
      role: values.role,
      businesses: values.businesses,
      active: true,
      createdAt: FieldValue.serverTimestamp(),
      createdBy: request.auth.uid,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: request.auth.uid
    });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error?.code === "auth/email-already-exists") {
      throw new HttpsError("already-exists", "A Firebase account already uses this email.");
    }
    if (error?.code === "auth/invalid-email") {
      throw new HttpsError("invalid-argument", "A valid email is required.");
    }
    if (user) {
      try {
        await auth.deleteUser(user.uid);
      } catch (cleanupError) {
        console.error("Could not roll back incomplete staff account creation.", cleanupError);
      }
    }
    console.error("Staff account creation failed.", error);
    throw new HttpsError("internal", "Could not create the staff account.");
  }
  await writeAudit({
    actorUid: request.auth.uid, actorEmail: request.auth.token.email,
    action: "USER_CREATED", details: `Created ${values.role} account ${user.email}`
  });
  return { uid: user.uid, email: user.email };
});

exports.updateStaffAccess = onCall(async request => {
  await requireAdmin(request);
  const uid = request.data?.uid;
  if (typeof uid !== "string" || uid === request.auth.uid) {
    throw new HttpsError("invalid-argument", "A different staff account must be selected.");
  }
  const values = validateStaff(request.data, false);
  const profileRef = db.doc(`users/${uid}`);
  const snapshot = await profileRef.get();
  if (!snapshot.exists || snapshot.data().active === false) throw new HttpsError("not-found", "Active staff account not found.");
  await auth.updateUser(uid, { displayName: values.displayName });
  await profileRef.update({
    displayName: values.displayName, role: values.role, businesses: values.businesses,
    updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid
  });
  await writeAudit({
    actorUid: request.auth.uid, actorEmail: request.auth.token.email,
    action: "USER_ACCESS_UPDATED", details: `Updated access for ${snapshot.data().email}`
  });
  return { success: true };
});

exports.deactivateStaff = onCall(async request => {
  await requireAdmin(request);
  const uid = request.data?.uid;
  if (typeof uid !== "string" || uid === request.auth.uid) {
    throw new HttpsError("invalid-argument", "A different staff account must be selected.");
  }
  const profileRef = db.doc(`users/${uid}`);
  const snapshot = await profileRef.get();
  if (!snapshot.exists || snapshot.data().active === false) throw new HttpsError("not-found", "Active staff account not found.");
  await auth.updateUser(uid, { disabled: true });
  await profileRef.update({
    active: false, updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid
  });
  await writeAudit({
    actorUid: request.auth.uid, actorEmail: request.auth.token.email,
    action: "USER_DEACTIVATED", details: `Deactivated ${snapshot.data().email}`
  });
  return { success: true };
});

exports.deleteMigrantRecord = onCall({ timeoutSeconds: 300, memory: "512MiB" }, async request => {
  const { businessId, recordId } = request.data || {};
  if (!businessIds.has(businessId) || typeof recordId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(recordId)) {
    throw new HttpsError("invalid-argument", "A valid business and migrant record are required.");
  }
  const access = await requireBusinessAccess(request, businessId);

  const rootRef = db.doc(`businesses/${businessId}/po_records/${recordId}`);
  const rootSnapshot = await rootRef.get();
  if (!rootSnapshot.exists) throw new HttpsError("not-found", "Migrant record not found.");

  const actorUid = request.auth.uid;
  if (!access.isAdmin && rootSnapshot.data().createdBy !== actorUid) {
    throw new HttpsError("permission-denied", "You can only delete records you created.");
  }
  const migrantRecords = new Map([[`${businessId}:${recordId}`, {
    businessId, ref: rootRef, data: rootSnapshot.data()
  }]]);

  let frontier = [{ businessId, recordId }];
  while (frontier.length) {
    const parentIdsByBusiness = new Map();
    for (const parent of frontier) {
      if (!parentIdsByBusiness.has(parent.businessId)) parentIdsByBusiness.set(parent.businessId, []);
      parentIdsByBusiness.get(parent.businessId).push(parent.recordId);
    }

    const childQueries = [...parentIdsByBusiness.entries()].flatMap(([parentBusinessId, parentRecordIds]) =>
      [...businessIds].flatMap(childBusinessId => {
        const collection = db.collection(`businesses/${childBusinessId}/po_records`);
        const queries = [];
        for (let index = 0; index < parentRecordIds.length; index += 30) {
          queries.push(collection
            .where("familyCaseBusinessId", "==", parentBusinessId)
            .where("familyCasePoRecordId", "in", parentRecordIds.slice(index, index + 30))
            .get());
        }
        return queries;
      }));
    const childSnapshots = await Promise.all(childQueries);
    const next = [];
    for (const child of childSnapshots.flatMap(snapshot => snapshot.docs)) {
      const childBusinessId = child.ref.parent.parent.id;
      const key = `${childBusinessId}:${child.id}`;
      if (migrantRecords.has(key)) continue;
      migrantRecords.set(key, { businessId: childBusinessId, ref: child.ref, data: child.data() });
      next.push({ businessId: childBusinessId, recordId: child.id });
    }
    frontier = next;
  }

  if (!access.isAdmin && [...migrantRecords.values()].some(record =>
    !access.assignedBusinesses.includes(record.businessId) || record.data.createdBy !== actorUid)) {
    throw new HttpsError(
      "permission-denied",
      "You can only delete records you created, and only when all linked records are in your assigned businesses."
    );
  }

  const adviceRecords = [];
  const deliveryRecords = [];
  for (const childBusinessId of businessIds) {
    const recordIds = [...migrantRecords.values()]
      .filter(record => record.businessId === childBusinessId)
      .map(record => record.ref.id);
    for (let index = 0; index < recordIds.length; index += 30) {
      const group = recordIds.slice(index, index + 30);
      const [advice, deliveries] = await Promise.all([
        db.collection(`businesses/${childBusinessId}/advice_records`).where("poRecordId", "in", group).get(),
        db.collection(`businesses/${childBusinessId}/delivery_records`).where("poRecordId", "in", group).get()
      ]);
      adviceRecords.push(...advice.docs);
      deliveryRecords.push(...deliveries.docs);
    }
  }

  if (!access.isAdmin && [...adviceRecords, ...deliveryRecords].some(record =>
    record.data().createdBy !== actorUid
      || !access.assignedBusinesses.includes(record.ref.parent.parent.id))) {
    throw new HttpsError(
      "permission-denied",
      "You can only delete records you created, and only when all linked records are in your assigned businesses."
    );
  }

  await Promise.all([...migrantRecords.values()].filter(record => !record.data.archived).map(record =>
    record.ref.update({
      archived: true, archivedAt: FieldValue.serverTimestamp(), archivedBy: actorUid,
      updatedAt: FieldValue.serverTimestamp(), updatedBy: actorUid
    })));

  const adviceRefs = adviceRecords.map(record => record.ref);
  const deliveryRefs = deliveryRecords.map(record => record.ref);
  const deleteInBatches = async refs => {
    for (let index = 0; index < refs.length; index += 450) {
      const batch = db.batch();
      refs.slice(index, index + 450).forEach(ref => batch.delete(ref));
      await batch.commit();
    }
  };
  await deleteInBatches(adviceRefs);
  await deleteInBatches(deliveryRefs);
  await deleteInBatches([...migrantRecords.values()].reverse().map(record => record.ref));

  await writeAudit({
    actorUid, actorEmail: request.auth.token.email,
    action: "MIGRANT_RECORD_CASCADE_DELETED",
    businessId, recordId,
    details: `Deleted ${migrantRecords.size} migrant record(s), ${adviceRefs.length} advice record(s), and ${deliveryRefs.length} delivery record(s)`
  });
  return {
    migrantRecords: migrantRecords.size,
    adviceRecords: adviceRefs.length,
    deliveryRecords: deliveryRefs.length
  };
});

exports.logLogin = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in is required.");
  const snapshot = await db.doc(`users/${request.auth.uid}`).get();
  if (!snapshot.exists || snapshot.data().active !== true) throw new HttpsError("permission-denied", "Account is inactive.");
  await writeAudit({
    actorUid: request.auth.uid, actorEmail: request.auth.token.email,
    action: "USER_LOGIN", details: "Successful sign-in"
  });
  return { success: true };
});

exports.auditRecordChanges = onDocumentWritten(
  "businesses/{businessId}/{recordCollection}/{recordId}",
  async event => {
    const collectionName = event.params.recordCollection;
    if (!["po_records", "advice_records", "delivery_records"].includes(collectionName)) return;
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    if (!before && !after) return;
    const isArchive = Boolean(after?.archived) && !before?.archived;
    const statusChanged = Boolean(before && after)
      && (before.supplied !== after.supplied || before.paid !== after.paid);
    const action = !before ? "RECORD_CREATED" : !after ? "RECORD_DELETED"
      : isArchive ? "RECORD_ARCHIVED" : statusChanged ? "RECORD_STATUS_CHANGED" : "RECORD_UPDATED";
    const actorUid = after?.updatedBy || after?.createdBy || before?.updatedBy || before?.createdBy || "unknown";
    await writeAudit({
      actorUid,
      action,
      businessId: event.params.businessId,
      recordId: event.params.recordId,
      details: `${collectionName}${isArchive ? " status changed to archived" : statusChanged ? " status changed" : ""}`
    });
  }
);
