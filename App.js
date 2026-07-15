import { useEffect, useRef, useState } from "react";
import {
  StyleSheet,
  View,
  Text,
  ActivityIndicator,
  Animated,
  Platform,
  ScrollView,
  RefreshControl,
} from "react-native";
import { WebView } from "react-native-webview";
import * as Notifications from "expo-notifications";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

// --- THE NEW NATIVE MODULE ---
import { GoogleSignin } from "@react-native-google-signin/google-signin";

import {
  registerForPushNotificationsAsync,
  sendTokenToBackend,
} from "./src/services/notificationService";
import { useWebViewBackHandler } from "./src/hooks/useWebViewBackHandler";
import { useWebViewPermissions } from "./src/hooks/useWebViewPermissions";

SplashScreen.preventAutoHideAsync().catch(() => {});

const customUserAgent =
  Platform.OS === "android"
    ? "Mozilla/5.0 (Linux; Android 13; SM-S901B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36"
    : "Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1";

const nativeAppFeelScript = `
  var meta = document.querySelector("meta[name=viewport]");
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'viewport';
    document.head.appendChild(meta);
  }
  meta.content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no';
  var style = document.createElement('style');
  style.innerHTML = '::-webkit-scrollbar { display: none !important; } * { -ms-overflow-style: none; scrollbar-width: none; }';
  document.head.appendChild(style);
  true; 
`;

export default function App() {
  const [expoPushToken, setExpoPushToken] = useState("");
  const [isWebviewLoading, setIsWebviewLoading] = useState(true);
  const [allowRefresh, setAllowRefresh] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const fadeAnim = useRef(new Animated.Value(1)).current;
  const notificationListener = useRef();
  const responseListener = useRef();
  const webViewRef = useRef(null);

  const { setCanGoBack } = useWebViewBackHandler(webViewRef);
  const { requestHardwarePermissions, handleAndroidPermissionRequest } =
    useWebViewPermissions();

  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});

    // --- CONFIGURE NATIVE GOOGLE LOGIN ---
    GoogleSignin.configure({
      // ⚠️ IMPORTANT: Paste your exact Google WEB Client ID here (the same one your backend uses)
      webClientId:
        "79908506184-3magb7h1nui8hlkt2uvsfsvl0tiekeda.apps.googleusercontent.com",
      offlineAccess: true,
    });

    registerForPushNotificationsAsync().then((token) => {
      if (token) setExpoPushToken(token);
      requestHardwarePermissions();
    });

    notificationListener.current =
      Notifications.addNotificationReceivedListener((notification) => {
        console.log("Notification received:", notification);
      });

    responseListener.current =
      Notifications.addNotificationResponseReceivedListener((response) => {
        console.log("User clicked notification:", response);
      });

    return () => {
      if (notificationListener.current) notificationListener.current.remove();
      if (responseListener.current) responseListener.current.remove();
    };
  }, []);

  const handleMessageFromWebsite = (event) => {
    try {
      const messageData = JSON.parse(event.nativeEvent.data);

      // --- NATIVE GOOGLE AUTH BRIDGE ---
      if (messageData.type === "TRIGGER_NATIVE_GOOGLE_AUTH") {
        (async () => {
          try {
            await GoogleSignin.hasPlayServices();
            const userInfo = await GoogleSignin.signIn();

            // Handle different versions of the Google Signin package response
            const idToken =
              userInfo.idToken || (userInfo.data && userInfo.data.idToken);

            if (webViewRef.current && idToken) {
              // Inject the token back into the React website
              webViewRef.current.injectJavaScript(`
                if (window.receiveGoogleTokenFromNative) {
                  window.receiveGoogleTokenFromNative('${idToken}');
                }
                true;
              `);
            }
          } catch (error) {
            console.error("Native Google Login Failed", error);
            // Cancel the loading spinner on the web side if they dismiss the native popup
            if (webViewRef.current) {
              webViewRef.current.injectJavaScript(`
                if (window.receiveGoogleTokenFromNative) {
                  window.receiveGoogleTokenFromNative('');
                }
                true;
              `);
            }
          }
        })();
      }

      if (messageData.type === "USER_LOGIN" && messageData.userId) {
        const loggedInUserId = messageData.userId;
        const jwtToken = messageData.token || null;

        if (expoPushToken) {
          sendTokenToBackend(loggedInUserId, expoPushToken, jwtToken);
        } else {
          registerForPushNotificationsAsync().then((token) => {
            if (token) {
              setExpoPushToken(token);
              sendTokenToBackend(loggedInUserId, token, jwtToken);
            }
          });
        }
      }

      if (messageData.type === "USER_LOGOUT") {
        console.log("User logged out on web, clearing mobile cache...");
        if (webViewRef.current) {
          webViewRef.current.clearCache(true);
          webViewRef.current.injectJavaScript(`
            try {
              localStorage.clear();
              sessionStorage.clear();
              document.cookie.split(";").forEach(function(c) { 
                document.cookie = c.replace(/^ +/, "").replace(/=.*/, "=;expires=" + new Date().toUTCString() + ";path=/"); 
              });
            } catch (e) {}
            true;
          `);
          // Clear native Google session
          GoogleSignin.signOut().catch(() => {});
        }
      }
    } catch (error) {
      console.error("Failed to parse message from WebView", error);
    }
  };

  const handleWebViewLoadEnd = () => {
    setRefreshing(false);
    Animated.timing(fadeAnim, {
      toValue: 0,
      duration: 400,
      useNativeDriver: true,
    }).start(() => {
      setIsWebviewLoading(false);
    });
  };

  const handleWebviewScroll = (e) => {
    const yOffset = e.nativeEvent.contentOffset.y;
    if (yOffset > 0 && allowRefresh) {
      setAllowRefresh(false);
    } else if (yOffset <= 0 && !allowRefresh) {
      setAllowRefresh(true);
    }
  };

  const onRefresh = () => {
    setRefreshing(true);
    if (webViewRef.current) {
      webViewRef.current.reload();
    }
    setTimeout(() => {
      setRefreshing(false);
    }, 2000);
  };

  return (
    <SafeAreaProvider>
      <SafeAreaView
        style={styles.safeArea}
        edges={["top", "left", "right", "bottom"]}
      >
        <StatusBar
          style="light"
          backgroundColor="#111111"
          translucent={false}
        />
        <View style={styles.container}>
          <ScrollView
            contentContainerStyle={{ flex: 1 }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                enabled={allowRefresh}
                colors={["#D32F2F"]}
              />
            }
          >
            <WebView
              ref={webViewRef}
              source={{ uri: "https://red-carpet.vip/" }}
              style={{ flex: 1 }}
              onLoadEnd={handleWebViewLoadEnd}
              onMessage={handleMessageFromWebsite}
              onScroll={handleWebviewScroll}
              javaScriptEnabled={true}
              domStorageEnabled={true}
              originWhitelist={["*"]}
              onNavigationStateChange={(navState) =>
                setCanGoBack(navState.canGoBack)
              }
              allowsBackForwardNavigationGestures={true}
              onPermissionRequest={handleAndroidPermissionRequest}
              allowsInlineMediaPlayback={true}
              mediaPlaybackRequiresUserAction={false}
              userAgent={customUserAgent}
              injectedJavaScript={nativeAppFeelScript}
              textZoom={100}
              setBuiltInZoomControls={false}
              setDisplayZoomControls={false}
              scalesPageToFit={false}
              bounces={true}
              nestedScrollEnabled={true}
              overScrollMode="content"
            />
          </ScrollView>

          {isWebviewLoading && (
            <Animated.View
              style={[styles.splashOverlay, { opacity: fadeAnim }]}
            >
              <View style={styles.logoContainer}>
                <Text style={styles.logoText}>
                  Red Carpet <Text style={styles.logoHighlight}>VIP</Text>
                </Text>
                <Text style={styles.subtitleText}>Exclusive Access</Text>
              </View>
              <ActivityIndicator
                size="large"
                color="#D32F2F"
                style={styles.spinner}
              />
            </Animated.View>
          )}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: "#111111" },
  container: { flex: 1, backgroundColor: "#111111" },
  splashOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#111111",
    zIndex: 999,
    justifyContent: "center",
    alignItems: "center",
  },
  logoContainer: { alignItems: "center" },
  logoText: {
    fontSize: 34,
    fontWeight: "800",
    color: "#ffffff",
    letterSpacing: -0.5,
  },
  logoHighlight: { color: "#D32F2F" },
  subtitleText: {
    fontSize: 14,
    color: "#888888",
    marginTop: 6,
    fontWeight: "500",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  spinner: { marginTop: 20 },
});
