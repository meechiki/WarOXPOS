import {getApps,initializeApp,applicationDefault} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
export function db(){const app=getApps()[0]||initializeApp({credential:applicationDefault(),projectId:process.env.FIREBASE_PROJECT_ID});return getFirestore(app)}
