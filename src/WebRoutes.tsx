/// <reference types="expo/types/metro-require" />
import { ExpoRoot } from 'expo-router';
import Head from 'expo-router/head';

declare const require: __MetroModuleApi.RequireFunction;

// Metro requires a literal directory when building a custom web entry.
const routes = require.context('./app', true, /\.tsx?$/);

export default function WebRoutes() {
  return <Head.Provider><ExpoRoot context={routes} /></Head.Provider>;
}
