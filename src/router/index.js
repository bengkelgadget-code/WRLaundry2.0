import { createRouter, createWebHashHistory } from 'vue-router';
import LoginView from '../views/LoginView.vue';
import AdminView from '../views/AdminView.vue';
import DashboardView from '../views/DashboardView.vue';
import ProduksiView from '../views/ProduksiView.vue';
import PengaturanView from '../views/PengaturanView.vue';
import StaffView from '../views/StaffView.vue';
import MasterDataView from '../views/MasterDataView.vue';

const router = createRouter({
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      name: 'login',
      component: LoginView
    },
    {
      path: '/admin',
      component: AdminView,
      children: [
        {
          path: '',
          name: 'admin-dashboard',
          component: DashboardView
        },
        {
          path: 'produksi',
          name: 'admin-produksi',
          component: ProduksiView
        },
        {
          path: 'pengaturan',
          name: 'admin-pengaturan',
          component: PengaturanView
        },
        {
          path: 'staff',
          name: 'admin-staff',
          component: StaffView
        },
        {
          path: ':sheet',
          name: 'admin-master',
          component: MasterDataView
        }
      ]
    },
    {
      path: '/staff',
      redirect: '/admin/staff'
    }
  ]
});

const isStaffAllowedRoute = (to) => {
  return to?.path === '/admin/staff' || to?.path === '/admin/pengaturan';
};

// Setup Firebase Auth guard (default-deny; localStorage TIDAK pernah dipercaya sebagai otorisasi permanen)
router.beforeEach(async (to, from) => {
  const { useAppStore } = await import('../stores/useAppStore');
  const store = useAppStore();

  // Terapkan syncQueue offline tertunda ke snapshot cache boot lebih awal (sekali di first paint)
  if (store.hasLoadedAnyData && (store.syncQueue || []).length > 0 && !store.hasFreshSync) {
    store.applyPendingSyncQueueToAppData();
  }

  // Jika navigasi berasal dari halaman admin menuju login setelah sesi lokal dihapus (mis. logout di StaffView)
  if (from.path.startsWith('/admin') && to.name === 'login' && !store.currentUser && !localStorage.getItem('zettbotUserAuth')) {
    await store.logoutUser();
    return true;
  }

  // Jalur cepat first-paint saat cold start SEBELUM Firebase Auth selesai hidrasi:
  // Hanya tampilkan shell + data cache lokal terikat UID, sementara Firebase Auth + RTDB tetap diverifikasi di latar
  if (!store.authReady) {
    if (store.hasOptimisticCachedSession) {
      const cachedRole = store.normalizeUserRole(store.currentUser?.Role);
      store.verifyAuthSessionInBackground(router);
      if (to.name === 'login' || to.path === '/') {
        return cachedRole === 'STAFF' ? '/admin/staff' : '/admin';
      }
      if (cachedRole === 'STAFF' && !isStaffAllowedRoute(to)) {
        return '/admin/staff';
      }
      return true;
    }

    // Tidak ada sesi/cache lokal: tampilkan layar Login seketika tanpa menunggu jaringan
    if (!localStorage.getItem('zettbotUserAuth')) {
      if (!store.isAuthTransitioning && !store.isMigratingAuth) {
        store.verifyAuthSessionInBackground(router);
      }
      if (to.name !== 'login') {
        return { name: 'login' };
      }
      return true;
    }
  }

  // Wajib menunggu Firebase Auth state + validasi ID token; zettbotUserAuth saja (tanpa cache UID terverifikasi) DITOLAK
  const fbUser = await store.waitForAuthReady();

  if (!fbUser) {
    if (!store.isAuthTransitioning) {
      store.clearCurrentUserSession('', store.currentUser?.UID || '');
    }
    if (to.name !== 'login') {
      return { name: 'login' };
    }
    return true;
  }

  // Saat sesi runtime ini sudah diverifikasi untuk UID yang sama, hindari unduh ulang appData/users tiap pindah menu / login baru
  const needFreshUserCheck =
    !store.authVerifiedOnce ||
    store.authVerifiedUid !== fbUser.uid ||
    !store.currentUser ||
    store.currentUser.UID !== fbUser.uid;
  const userProfile = await store.resolveAuthenticatedUser(fbUser, needFreshUserCheck);
  const role = store.normalizeUserRole(userProfile?.Role);

  if (!userProfile || !role) {
    if (to.name !== 'login') {
      return { name: 'login' };
    }
    return true;
  }

  // Sudah terautentikasi dan valid: cegah masuk ke halaman login
  if (to.name === 'login' || to.path === '/') {
    if (role === 'STAFF') {
      return '/admin/staff';
    }
    if (role === 'ADMIN') {
      return '/admin';
    }
  }

  // Batasi Staff hanya ke halaman POS Staff (/admin/staff) dan Pengaturan Perangkat (/admin/pengaturan)
  if (role === 'STAFF') {
    if (!isStaffAllowedRoute(to)) {
      return '/admin/staff';
    }
    return true;
  }

  if (role === 'ADMIN') {
    return true;
  }

  // Default-deny untuk role yang tidak dikenal
  await store.logoutUser('Akses ditolak: role pengguna tidak dikenal.');
  return { name: 'login' };
});

export default router;
