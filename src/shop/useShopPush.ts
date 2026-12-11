import { Capacitor } from '@capacitor/core';
import { useEffect, useRef } from 'react';
import {
  ensureShopChannel,
  onPushReceived,
  onPushTap,
  registerShopDevice,
  showShopNotification,
} from '@/services/push';
import { isShopChatLink } from './api/deepLink';
import { useShopApi } from './ShopApiProvider';

/**
 * This phone, registered with the shop.
 *
 * Three separate jobs, and all of them have to happen on a phone that has already
 * joined a shop:
 *
 *  · **Register.** The shop backend addresses a farmer by his credential plus a
 *    device token, so the token is sent through `farmer_api_register_device` every
 *    time the app opens. FCM rotates tokens; the shop backend moves its row rather
 *    than adding one, so a phone opened daily never accumulates duplicates.
 *  · **Route a tap.** Every push the shop sends carries `data.route`, and for a
 *    farmer that is `/` — open the conversation. The route is used as a signal, not
 *    as a URL: the app has one conversation, and a route it does not recognise must
 *    not navigate anywhere.
 *  · **Draw an arrival.** A push that arrives with the app open is never drawn by
 *    Android, so the phone stayed silent at the one moment the message was most
 *    relevant. It is drawn here on the shop's channel instead.
 */
export function useShopPush(onOpenConversation: () => void): void {
  const { status, credential } = useShopApi();
  const token = credential?.token ?? null;
  const open = useRef(onOpenConversation);
  open.current = onOpenConversation;

  /*
   * The channel exists before the first push can arrive, whether or not this phone
   * has joined a shop yet. Android drops a notification whose channel is missing,
   * silently — a sender naming `agrishop` would then look like a push that was never
   * sent.
   */
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void ensureShopChannel();
  }, []);

  useEffect(() => {
    if (status !== 'ready' || !token) return;
    if (!Capacitor.isNativePlatform()) return;

    void registerShopDevice(token);
  }, [status, token]);

  /*
   * Coming back to the app is the moment a permission granted elsewhere takes
   * effect: the farmer turns on notifications in Alert settings, returns, and this
   * registers the token without needing a restart. It also retries a registration
   * that failed while the phone was offline.
   */
  useEffect(() => {
    if (status !== 'ready' || !token) return;
    if (!Capacitor.isNativePlatform()) return;

    let remove: (() => void) | undefined;
    let cancelled = false;

    void import('@capacitor/app')
      .then(({ App }) =>
        App.addListener('appStateChange', ({ isActive }) => {
          if (isActive) void registerShopDevice(token);
        }),
      )
      .then((handle) => {
        if (cancelled) void handle.remove();
        else remove = () => void handle.remove();
      });

    return () => {
      cancelled = true;
      remove?.();
    };
  }, [status, token]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let remove: (() => void) | undefined;

    void onPushReceived((message) => {
      void showShopNotification(message.title, message.body, message.data);
    }).then((detach) => {
      remove = detach;
    });

    return () => remove?.();
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let remove: (() => void) | undefined;

    void onPushTap((route) => {
      if (!route || route === '/') open.current();
    }).then((detach) => {
      remove = detach;
    });

    return () => remove?.();
  }, []);

  /*
   * A tap that starts the app from cold.
   *
   * The plugin only reports a notification action to an app that is already
   * running, so a farmer who tapped the notification with the app closed landed on
   * Home. The sender's `click_action` is `agrishop://chat`, which Android delivers
   * as an ordinary VIEW intent — the same intent the launch URL and the sticker's
   * links use — and this reads it on both paths.
   */
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let remove: (() => void) | undefined;
    let cancelled = false;

    void (async () => {
      try {
        const { App } = await import('@capacitor/app');
        const launch = await App.getLaunchUrl();
        if (cancelled) return;
        if (isShopChatLink(launch?.url)) open.current();

        const listener = await App.addListener('appUrlOpen', ({ url }) => {
          if (isShopChatLink(url)) open.current();
        });
        if (cancelled) void listener.remove();
        else remove = () => void listener.remove();
      } catch {
        // No App plugin: a tap is then only reported while the app is running.
      }
    })();

    return () => {
      cancelled = true;
      remove?.();
    };
  }, []);
}
