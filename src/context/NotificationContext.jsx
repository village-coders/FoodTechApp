import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { AuthContext } from './AuthContext';
import { getNotifications, markNotificationRead, markAllNotificationsRead } from '../api/notifications';
import { getAddOns } from '../api/addOns';
import { subscribeToWebPush } from '../lib/push';

export const NotificationContext = createContext(null);

function showDeviceNotification(title, body, url = '/') {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    if (navigator.serviceWorker?.ready) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.showNotification(title, {
          body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          data: { url },
          tag: `hfa-${title}-${body}`.slice(0, 60)
        });
      }).catch(() => {});
    } else {
      new Notification(title, { body, icon: '/pwa-192x192.png' });
    }
  } catch {
    // ignore
  }
}

export function NotificationProvider({ children }) {
  const { user } = useContext(AuthContext);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [todoItems, setTodoItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [liveAlert, setLiveAlert] = useState(null);
  const [deviceAlertPermission, setDeviceAlertPermission] = useState(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );

  const seenIdsRef = useRef(new Set());
  const initializedRef = useRef(false);

  const fetchAll = useCallback(async () => {
    if (!user) return;
    try {
      const [notifRes, addOnsRes] = await Promise.all([
        getNotifications().catch(() => ({ data: [], unreadCount: 0 })),
        getAddOns().catch(() => ({ data: [] }))
      ]);

      const notifList = Array.isArray(notifRes?.data) ? notifRes.data : [];
      const serverUnread = typeof notifRes?.unreadCount === 'number'
        ? notifRes.unreadCount
        : notifList.filter(n => !n.is_read).length;

      const allAddOns = Array.isArray(addOnsRes?.data) ? addOnsRes.data : (Array.isArray(addOnsRes) ? addOnsRes : []);
      const userId = String(user?.id || user?._id || '');
      const userEmail = user?.email?.toLowerCase();

      const pendingAddOns = allAddOns.filter(a => {
        const mainFtId = String(a.assigned_food_tech?._id || a.assigned_food_tech?.id || a.assigned_food_tech || '');
        const mainFtEmail = a.assigned_food_tech?.email?.toLowerCase();
        const matchesMain = (userId && mainFtId === userId) || (userEmail && mainFtEmail && mainFtEmail === userEmail);

        const matchesArray = Array.isArray(a.assigned_food_techs) && a.assigned_food_techs.some(ft => {
          const ftId = String(ft?._id || ft?.id || ft || '');
          const ftEmail = ft?.email?.toLowerCase();
          return (userId && ftId === userId) || (userEmail && ftEmail && ftEmail === userEmail);
        });

        const isMine = Boolean(matchesMain || matchesArray);
        const isPending = [
          'ft_assigned',
          'inspection_assigned',
          'assigned',
          'product_approval_form_enabled',
          'product_form_submitted',
          'product_approval_form_submitted'
        ].includes(a.status);
        return isMine && isPending;
      });

      const todos = pendingAddOns.map(a => {
        const company = a.client_id?.company_name || a.company_name || 'Applicant Company';
        const appNo = a.application_number || '';
        const isFormSubmitted = String(a.status || '').includes('submitted');
        return {
          id: `todo-addon-${a._id}-${a.status}`,
          title: isFormSubmitted ? '📄 Product Form Submitted' : '🧪 Add-on Assigned for Review',
          message: `${company}${appNo ? ` (${appNo})` : ''} ${isFormSubmitted ? 'submitted Product Approval Form responses.' : 'needs your Food Tech review.'}`,
          route: `/addon/${a._id}`,
          routeState: { app: a },
          created_at: a.updatedAt || a.createdAt,
          type: isFormSubmitted ? 'success' : 'info'
        };
      });

      const currentUnread = notifList.filter(n => !n.is_read);
      if (initializedRef.current) {
        const newNotif = currentUnread.find(n => !seenIdsRef.current.has(String(n._id)));
        const newTodo = todos.find(t => !seenIdsRef.current.has(t.id));

        if (newNotif) {
          setLiveAlert({
            id: newNotif._id,
            title: newNotif.title,
            message: newNotif.message,
            route: newNotif.link || '/',
            type: newNotif.type || 'info'
          });
          navigator.vibrate?.([80, 40, 80]);
          showDeviceNotification(newNotif.title, newNotif.message, newNotif.link || '/');
        } else if (newTodo) {
          setLiveAlert({
            id: newTodo.id,
            title: newTodo.title,
            message: newTodo.message,
            route: newTodo.route,
            routeState: newTodo.routeState,
            type: newTodo.type
          });
          navigator.vibrate?.([80, 40, 80]);
          showDeviceNotification(newTodo.title, newTodo.message, newTodo.route);
        }
      }

      notifList.forEach(n => seenIdsRef.current.add(String(n._id)));
      todos.forEach(t => seenIdsRef.current.add(t.id));
      initializedRef.current = true;

      setNotifications(notifList);
      setUnreadCount(serverUnread);
      setTodoItems(todos);

      const totalCount = serverUnread + todos.length;
      if (totalCount > 0) {
        navigator.setAppBadge?.(totalCount).catch?.(() => {});
      } else {
        navigator.clearAppBadge?.().catch?.(() => {});
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setNotifications([]);
      setUnreadCount(0);
      setTodoItems([]);
      initializedRef.current = false;
      seenIdsRef.current.clear();
      return;
    }

    setLoading(true);
    fetchAll();
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      subscribeToWebPush('Food Tech App');
    }

    const interval = setInterval(fetchAll, 25000);
    const onFocus = () => fetchAll();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') fetchAll();
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('hfa-socket-notification', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('hfa-socket-notification', onFocus);
    };
  }, [user, fetchAll]);

  const markAsRead = async (id) => {
    setNotifications(prev => prev.map(n => n._id === id ? { ...n, is_read: true } : n));
    setUnreadCount(prev => Math.max(0, prev - 1));
    try {
      await markNotificationRead(id);
    } catch {
      // ignore
    }
  };

  const markAllAsRead = async () => {
    setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
    setUnreadCount(0);
    try {
      await markAllNotificationsRead();
    } catch {
      // ignore
    }
  };

  const requestDeviceAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    const perm = await Notification.requestPermission();
    setDeviceAlertPermission(perm);
    if (perm === 'granted') {
      await subscribeToWebPush('Food Tech App');
      showDeviceNotification('Push Notifications Enabled', 'You will now receive instant HFA Food Tech alerts even when the app is closed.', '/');
    }
    return perm;
  };

  const dismissLiveAlert = () => setLiveAlert(null);

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        todoItems,
        todoCount: todoItems.length,
        totalBadgeCount: unreadCount + todoItems.length,
        loading,
        liveAlert,
        dismissLiveAlert,
        refreshNotifications: fetchAll,
        markAsRead,
        markAllAsRead,
        deviceAlertPermission,
        requestDeviceAlerts
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}
