# IOM Records Management System (IOM RMS)

A responsive vanilla JavaScript application for Purchase Order, Advice and Delivery records across five separately scoped businesses. Firebase Authentication handles staff sign-in; Cloud Firestore stores records; Cloud Functions provide privileged user-management and audit operations.

> **Sensitive-data notice:** This starter is not an IOM-approved production system. Do not enter real migrant records until IOM IT/security, legal, privacy and data-residency stakeholders approve the Firebase project, hosting location, access model, retention, incident response and deployment. Use only synthetic data during development.

## Features

- Staff sign-in and role/business-scoped navigation.
- Staff can view and edit only their own Advice and Delivery records in assigned businesses. Staff can view all POs in assigned businesses to search and link them from Advice records, but can edit only their own POs. Users with the `ADMIN` role can view and manage all records.
- PO, Advice and Delivery create/edit/archive flows, validation and business-scoped PO links. Advice PO selection can be searched by migrant name or PO number; each advice record can include multiple migrant names, one per line, one total amount, and an advice number.
- PO records include migrant code, adult/child classification and family-case linking; Boy/Girl category is shown only for children. Invoice numbers are available on PO, Advice and Delivery records.
- Staff can create records in assigned businesses and can view, edit, or delete only their own Advice and Delivery records. They can view all POs in assigned businesses, but can edit or delete only their own POs. Admins can view and manage records across all businesses.
- PO numbers are user-entered; Delivery IDs are generated internally and stored as business-scoped document IDs.
- Search and date/category/status filters.
- Dashboard totals, business overview, recent records and current-month counts calculated from Firestore records.
- Reports with business/date/type filters, Excel-compatible CSV export and browser print / Save as PDF.
- Admin-only staff provisioning, role/business assignments, and deactivation; staff and admins can permanently delete migrant records using trusted Cloud Functions.
- Append-only activity log written by Cloud Functions, inaccessible to clients for writes.
- Firestore rules deny access unless an active user profile is provisioned.

## Project files

- `index.html`, `styles.css`, `js/`: static front end.
- `js/config.js`: Firebase web app configuration (public client settings only).
- `firestore.rules`: access controls and schema validation.
- `functions/`: privileged account operations and record audit trigger.
- `firebase.json`: Hosting, rules and Functions deployment configuration.

## Firebase setup

1. Obtain approval from IOM IT/security before creating or using a project for production. Choose an approved region and configure billing, backups, retention, monitoring and incident response.
2. Create a Firebase project. Register a Web app and enable **Email/Password** in Authentication.
3. Create a Cloud Firestore database in the approved region. Keep production records out of development and test projects.
4. Put the Web app's `apiKey`, `authDomain`, `projectId` and `appId` in `js/config.js`. These are client configuration values, not service-account credentials. Do not put private keys or service-account JSON in this project.
5. Install the Firebase CLI and authenticate an authorised deployer. From the project root:

   ```sh
   firebase login
   firebase use --add
   ```

6. Install Cloud Functions dependencies:

   ```sh
   cd functions
   npm install
   cd ..
   ```

7. Deploy Firestore rules, Cloud Functions and Hosting:

   ```sh
   firebase deploy --only firestore:rules,firestore:indexes,functions,hosting
   ```

   Functions require a Firebase project on the Blaze plan. Review the generated IAM grants and function region before deployment. `functionsRegion` in `js/config.js` must match the Functions deployment region.
8. Serve locally using Firebase Hosting emulator or another local static server. The app uses ES modules and must not be opened as a `file://` URL:

   ```sh
   firebase emulators:start --only hosting,auth,firestore,functions
   ```

   Configure the Firebase Emulator Suite for the project, including `firebase emulators:export` / synthetic fixtures if needed. Do not use production records as test fixtures.

## Initial administrator provisioning

No default account, default password, or permissive rules are included.

1. Create the first authorised administrator in Firebase Authentication using the approved administrative process.
2. In Firestore, create `users/{AUTH_UID}` for that account. The UID must match Authentication. Example profile:

   ```json
   {
     "email": "admin@example.org",
     "displayName": "Records Administrator",
     "role": "ADMIN",
     "businesses": [],
     "active": true
   }
   ```

3. Deploy `firestore.rules` and Functions before granting application access. The profile collection is client read-only; user provisioning and changes are done by an authorised administrator through the Cloud Function-backed UI after initial bootstrap.

## Firestore structure

```text
users/{uid}
businesses/{businessId}
businesses/{businessId}/po_records/{PO_NUMBER}
businesses/{businessId}/advice_records/{autoId}
businesses/{businessId}/delivery_records/{GENERATED_DELIVERY_ID}
activity_logs/{autoId}
```

Allowed business IDs: `kasieyatama`, `kims_palor`, `shaw_trading`, `mobile_phone`, `softdrinks`. PO numbers entered by users are trimmed, uppercased, and limited to letters, digits, `_` and `-`; they serve as document IDs. Delivery IDs are generated internally and used as document IDs. Each created record stores `createdAt`, `createdBy`, `updatedAt`, `updatedBy`, and `archived`. Staff can access records only in assigned businesses. They can read all POs in those businesses, but can edit only POs whose `createdBy` matches their account; Advice and Delivery records are visible only to their creator. Accounts with the `ADMIN` role can access all records. Archive is a soft-delete. Staff and admins can permanently delete migrant records through a trusted Cloud Function; staff can delete only records they created, and only when every linked record is also theirs and within their assigned businesses. Otherwise an admin must delete it. Direct client deletes remain denied by Firestore rules. Advice records can reference any non-archived PO in the same business; Delivery records remain limited to a PO created by the same staff member or accessible to an admin. New Advice records require an Advice Number (up to 80 characters); existing records need one when next edited. Invoice numbers remain optional on PO, Advice, and Delivery records. PO records may also store `migrantCode`, `invoiceNumber`, and `ageGroup` (`Adult` or `Child`). The Boy/Girl `category` applies to Child records only. A child PO links to an active Family Case using `familyCaseBusinessId` and `familyCasePoNumber`. Existing records without these new fields remain valid and do not require backfilling.

Staff Advice and Delivery queries are constrained to their own records in assigned businesses. Staff can read all PO records in assigned businesses so the Advice form can search and link any active PO; the main PO list and edits remain limited to their own records. Accounts with the `ADMIN` role, including Charles and Zeezo, can view all PO, Advice, and Delivery records across businesses. Only assign the `ADMIN` role to authorised accounts. Deploy the updated Firestore rules, indexes, application, and Functions together.

User profile `role` is `ADMIN` or `STAFF`; staff profiles have a `businesses` array. The Cloud Functions use the Admin SDK only on the server and never store a password in Firestore. Audit logs contain actor, action, business/record identifiers and timestamp; do not include migrant names or other unnecessary sensitive data in log details.

## Security notes

- Firestore rules are the enforcement boundary; the UI is not trusted.
- User profiles cannot be created or changed by client SDK calls. The initial Admin profile must be provisioned by a trusted project administrator; later management uses callable Functions that verify the caller's active Admin profile.
- `activity_logs` is read-only to Admins and has no client write permission. Cloud Functions writes login, account and record-change events.
- Firebase Web API keys are not secrets, but they must be restricted where appropriate. Never expose service-account credentials.
- Review rules, Functions, hosting headers, user lifecycle, backups, monitoring and all third-party dependencies before production use.
- Configure App Check, MFA, approved password policies, least-privilege IAM, retention/backup controls and data-location settings in accordance with IOM policy before production.

## Operational limitations

- CSV export is compatible with Excel; it is not a native `.xlsx` workbook. PDF is produced with the browser's print dialog.
- Archived records remain stored and omitted from standard views. Permanent deletion cascades to associated records and is not reversible.
- A deactivated user's Authentication account is disabled, and the Firestore profile is marked inactive.
- The default Firebase config is a placeholder, so the app will not connect until configured.
#   i o m _ r e c o r d s  
 # iom_records
