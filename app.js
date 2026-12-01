(function () {
  'use strict';

  var KEYS = {
    sound: 'xz_sound_v1',
    profile: 'xz_profile_v1',
    dishes: 'xz_dishes_v1',
    orders: 'xz_orders_v1'
  };

  var SEED_DISHES = [
    { name: '红烧肉', price: 38, category: '热菜', desc: '肥而不腻，酱香浓郁', emoji: '🍖' },
    { name: '宫保鸡丁', price: 32, category: '热菜', desc: '酸甜微辣，花生酥脆', emoji: '🍗' },
    { name: '麻婆豆腐', price: 22, category: '热菜', desc: '麻辣鲜香，下饭首选', emoji: '🌶️' },
    { name: '清炒时蔬', price: 18, category: '热菜', desc: '当季蔬菜，清爽解腻', emoji: '🥬' },
    { name: '凉拌黄瓜', price: 12, category: '凉菜', desc: '清脆爽口，开胃小菜', emoji: '🥒' },
    { name: '口水鸡', price: 28, category: '凉菜', desc: '皮滑肉嫩，红油飘香', emoji: '🍗' },
    { name: '米饭', price: 3, category: '主食', desc: '东北大米，粒粒分明', emoji: '🍚' },
    { name: '手工水饺', price: 20, category: '主食', desc: '现包现煮，鲜香多汁', emoji: '🥟' },
    { name: '番茄蛋汤', price: 12, category: '汤品', desc: '酸甜开胃，家常味道', emoji: '🍅' },
    { name: '酸梅汤', price: 8, category: '饮品', desc: '冰镇解辣，生津止渴', emoji: '🥤' }
  ];

  var ORDER_FILTERS = [
    { key: 'pending', label: '待接单' },
    { key: 'cooking', label: '制作中' },
    { key: 'done', label: '已完成' },
    { key: 'all', label: '全部' }
  ];

  var STATUS_TEXT = { pending: '待接单', cooking: '制作中', done: '已完成' };
  var STATUS_CLASS = { pending: 'status-pending', cooking: 'status-cooking', done: 'status-done' };

  var state = {
    dishes: [],
    orders: [],
    cart: {},
    category: '全部',
    orderFilter: 'pending',
    role: 'customer',
    soundEnabled: false,
    profile: { table: 'A01', guest: '' }
  };

  var knownOrderIds = new Set();
  var highlightIds = new Set();
  var editingDishId = null;
  var audioCtx = null;
  var toastTimer = null;
  var eventSource = null;
  var busy = false;
  var deferredPrompt = null;
  var promptSeen = false;
  var staticMode = false;
  var bc = null;
  var clientId = Math.random().toString(36).slice(2, 10);

  var el = {};

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function money(value) {
    return '¥' + Number(value || 0).toFixed(2);
  }

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  function isToday(ts) {
    var a = new Date(ts);
    var b = new Date();
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function readPref(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function writePref(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  function setDbStatus(text, cls) {
    if (!el.dbStatus) return;
    el.dbStatus.textContent = text;
    el.dbStatus.className = 'db-status ' + cls;
  }

  function apiUrl(path) {
    var base = String(window.XIAOZAO_API_BASE || '').replace(/\/$/, '');
    return base ? base + '/' + path : path;
  }

  function api(path, options) {
    var init = Object.assign({ headers: { 'Content-Type': 'application/json' } }, options || {});
    return fetch(apiUrl(path), init)
      .then(function (res) {
        return res.json().catch(function () { throw new Error('服务返回格式异常'); }).then(function (data) {
          if (!res.ok || data.error) throw new Error(data.error || ('请求失败 ' + res.status));
          return data;
        });
      })
      .catch(function (err) {
        if (err instanceof TypeError) throw new Error('无法连接数据库服务，请先运行 node server.js');
        throw err;
      });
  }

  function loadStaticData() {
    var raw = localStorage.getItem(KEYS.dishes);
    if (raw === null) {
      var now = Date.now();
      state.dishes = SEED_DISHES.map(function (d, i) {
        return {
          id: 'd_seed_' + i, name: d.name, price: d.price, category: d.category,
          desc: d.desc, emoji: d.emoji, available: true, createdAt: now + i
        };
      });
      localStorage.setItem(KEYS.dishes, JSON.stringify(state.dishes));
    } else {
      try { state.dishes = JSON.parse(raw) || []; } catch (e) { state.dishes = []; }
    }
    try { state.orders = JSON.parse(localStorage.getItem(KEYS.orders) || '[]') || []; }
    catch (e) { state.orders = []; }
    knownOrderIds = new Set(state.orders.map(function (o) { return o.id; }));
  }

  function persistStatic() {
    try {
      localStorage.setItem(KEYS.dishes, JSON.stringify(state.dishes));
      localStorage.setItem(KEYS.orders, JSON.stringify(state.orders));
    } catch (e) {}
  }

  function broadcastStatic() {
    if (bc) bc.postMessage({ source: clientId, dishes: state.dishes, orders: state.orders });
  }

  function syncStaticFromStorage() {
    if (!staticMode) return;
    try { state.dishes = JSON.parse(localStorage.getItem(KEYS.dishes) || '[]') || []; }
    catch (e) { state.dishes = []; }
    try { state.orders = JSON.parse(localStorage.getItem(KEYS.orders) || '[]') || []; }
    catch (e) { state.orders = []; }
    var fresh = state.orders.filter(function (o) { return !knownOrderIds.has(o.id); });
    knownOrderIds = new Set(state.orders.map(function (o) { return o.id; }));
    markFresh(fresh);
    renderAll();
    handleNewOrders(fresh);
  }

  function setupStaticSync() {
    try {
      bc = new BroadcastChannel('xiaozao-static');
      bc.onmessage = function (event) {
        var data = event.data;
        if (!data || data.source === clientId || !staticMode) return;
        state.dishes = data.dishes || [];
        state.orders = data.orders || [];
        var fresh = state.orders.filter(function (o) { return !knownOrderIds.has(o.id); });
        knownOrderIds = new Set(state.orders.map(function (o) { return o.id; }));
        markFresh(fresh);
        renderAll();
        handleNewOrders(fresh);
      };
    } catch (e) { bc = null; }
    window.addEventListener('storage', function (event) {
      if (event.key && (event.key === KEYS.dishes || event.key === KEYS.orders)) syncStaticFromStorage();
    });
  }

  function makeStaticOrder(payload) {
    var now = Date.now();
    return {
      id: 'o_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 7),
      code: payload.code,
      table: payload.table,
      customer: payload.customer,
      items: payload.items,
      total: payload.total,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };
  }

  function withBusy(task) {
    if (busy) { toast('正在处理，请稍候'); return Promise.resolve(); }
    busy = true;
    return Promise.resolve()
      .then(task)
      .catch(function (err) { toast(err.message || '操作失败，请重试'); })
      .then(function () { busy = false; });
  }

  function toast(message) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 2600);
  }

  function loadPrefs() {
    state.soundEnabled = readPref(KEYS.sound, false);
    state.profile = readPref(KEYS.profile, { table: 'A01', guest: '' });
    var params = new URLSearchParams(window.location.search);
    var role = params.get('role');
    state.role = role === 'merchant' || role === 'customer' ? role : 'customer';
  }

  function setupRealtime() {
    if (staticMode || eventSource || !window.EventSource) return;
    eventSource = new EventSource(apiUrl('api/events'));
    eventSource.onmessage = function () { refreshFromServer(); };
    eventSource.onopen = function () { setDbStatus('数据库已连接', 'online'); };
    eventSource.onerror = function () { setDbStatus('连接中断，正在重试…', 'connecting'); };
  }

  function loadFromServer() {
    setDbStatus('正在连接数据库…', 'connecting');
    return api('api/bootstrap').then(function (data) {
      if (!data || !Array.isArray(data.dishes) || !Array.isArray(data.orders)) {
        throw new Error('服务返回格式异常');
      }
      state.dishes = data.dishes;
      state.orders = data.orders;
      knownOrderIds = new Set(state.orders.map(function (o) { return o.id; }));
      setDbStatus('数据库已连接', 'online');
      renderAll();
      setupRealtime();
    }).catch(function () {
      staticMode = true;
      loadStaticData();
      setDbStatus('静态演示模式 · 数据仅存本机', 'local');
      renderAll();
      setupStaticSync();
      toast('未检测到数据库服务，已切换为静态演示模式');
    });
  }

  function refreshFromServer() {
    if (staticMode) {
      syncStaticFromStorage();
      return Promise.resolve();
    }
    return api('api/bootstrap').then(function (data) {
      var fresh = data.orders.filter(function (o) { return !knownOrderIds.has(o.id); });
      knownOrderIds = new Set(data.orders.map(function (o) { return o.id; }));
      state.dishes = data.dishes || [];
      state.orders = data.orders || [];
      markFresh(fresh);
      renderAll();
      handleNewOrders(fresh);
      setDbStatus('数据库已连接', 'online');
    }).catch(function (err) {
      setDbStatus('连接中断，正在重试…', 'connecting');
    });
  }

  function markFresh(orders) {
    orders.forEach(function (o) {
      highlightIds.add(o.id);
      setTimeout(function () {
        highlightIds.delete(o.id);
        if (state.role === 'merchant') renderMerchantOrders();
      }, 3000);
    });
  }

  function handleNewOrders(fresh) {
    if (!fresh.length || state.role !== 'merchant') return;
    var pending = fresh.filter(function (o) { return o.status === 'pending'; });
    if (state.soundEnabled && pending.length) {
      playChime();
      toast('🔔 新订单！' + fresh[0].table + ' 桌');
    } else {
      toast('收到新订单：' + fresh[0].table + ' 桌');
    }
  }

  function ensureAudio() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    return audioCtx;
  }

  function playChime() {
    var ctx = ensureAudio();
    if (!ctx) { toast('当前浏览器不支持提示音'); return; }
    var schedule = function () {
      var now = ctx.currentTime + 0.02;
      [0, 0.22, 0.44].forEach(function (offset) {
        [0, 0.1].forEach(function (inner, j) {
          var osc = ctx.createOscillator();
          var gain = ctx.createGain();
          var t = now + offset + inner;
          osc.type = 'sine';
          osc.frequency.setValueAtTime(j === 0 ? 880 : 1174.66, t);
          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.exponentialRampToValueAtTime(0.16, t + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.18);
        });
      });
    };
    if (ctx.state === 'suspended') ctx.resume().then(schedule).catch(function () {});
    else schedule();
  }

  function renderRole() {
    var isCustomer = state.role === 'customer';
    el.customerView.classList.toggle('hidden', !isCustomer);
    el.merchantView.classList.toggle('hidden', isCustomer);
    Array.prototype.forEach.call(document.querySelectorAll('.role-btn'), function (btn) {
      btn.classList.toggle('active', btn.dataset.role === state.role);
    });
    try {
      var url = new URL(window.location.href);
      url.searchParams.set('role', state.role);
      window.history.replaceState(null, '', url.toString());
    } catch (e) {}
  }

  function renderFilters() {
    var categories = ['全部'];
    state.dishes.forEach(function (d) {
      if (d.category && categories.indexOf(d.category) === -1) categories.push(d.category);
    });
    el.categoryFilter.innerHTML = categories.map(function (c) {
      return '<button type="button" class="chip' + (c === state.category ? ' active' : '') +
        '" data-category="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('');

    el.orderFilter.innerHTML = ORDER_FILTERS.map(function (f) {
      var count = f.key === 'all'
        ? state.orders.length
        : state.orders.filter(function (o) { return o.status === f.key; }).length;
      return '<button type="button" class="chip' + (f.key === state.orderFilter ? ' active' : '') +
        '" data-filter="' + f.key + '">' + f.label + ' ' + count + '</button>';
    }).join('');
  }

  function renderDishes() {
    var list = state.dishes.filter(function (d) {
      return state.category === '全部' || d.category === state.category;
    });
    if (!list.length) {
      el.dishGrid.innerHTML = '<div class="empty-state">这个分类暂时没有菜品</div>';
      return;
    }
    el.dishGrid.innerHTML = list.map(function (d) {
      var qty = state.cart[d.id] || 0;
      return '<article class="dish-card' + (d.available ? '' : ' sold-out') + '">' +
        '<div class="dish-emoji">' + esc(d.emoji || '🍲') + '</div>' +
        '<div class="dish-name">' + esc(d.name) + '</div>' +
        '<div class="dish-desc">' + esc(d.desc || '暂无描述') + '</div>' +
        '<div class="dish-bottom">' +
          '<span class="price"><small>¥</small>' + Number(d.price).toFixed(2) + '</span>' +
          (d.available
            ? '<button type="button" class="primary-btn" data-action="add" data-id="' + esc(d.id) + '">' +
              (qty ? '再加一份 +' : '加入餐盘') + '</button>'
            : '<button type="button" class="ghost-btn" disabled>已售罄</button>') +
        '</div></article>';
    }).join('');
  }

  function renderCart() {
    var ids = Object.keys(state.cart).filter(function (id) { return state.cart[id] > 0; });
    var count = ids.reduce(function (sum, id) { return sum + state.cart[id]; }, 0);
    var total = ids.reduce(function (sum, id) {
      var dish = state.dishes.find(function (d) { return d.id === id; });
      return sum + (dish ? dish.price * state.cart[id] : 0);
    }, 0);

    el.cartCount.textContent = count;
    el.cartTotal.textContent = money(total);
    el.submitOrder.disabled = count === 0;

    if (!ids.length) {
      el.cartItems.innerHTML = '<div class="cart-empty">餐盘还是空的，先挑几道菜吧 🍜</div>';
      return;
    }

    el.cartItems.innerHTML = ids.map(function (id) {
      var dish = state.dishes.find(function (d) { return d.id === id; });
      if (!dish) return '';
      return '<div class="cart-item">' +
        '<div><div class="cart-item-name">' + esc(dish.emoji || '🍲') + ' ' + esc(dish.name) + '</div>' +
        '<div class="cart-item-price">' + money(dish.price) + ' / 份</div></div>' +
        '<div class="qty-control">' +
          '<button type="button" class="qty-btn" data-cart="dec" data-id="' + esc(id) + '" aria-label="减少">−</button>' +
          '<span class="qty-num">' + state.cart[id] + '</span>' +
          '<button type="button" class="qty-btn" data-cart="inc" data-id="' + esc(id) + '" aria-label="增加">+</button>' +
        '</div></div>';
    }).join('');
  }

  function orderCard(order, compact) {
    var items = order.items.map(function (i) {
      return '<span class="order-item-chip">' + esc(i.emoji || '🍽️') + ' ' + esc(i.name) + ' ×' + i.qty + '</span>';
    }).join('');

    var actions = '';
    if (!compact) {
      if (order.status === 'pending') {
        actions = '<button type="button" class="primary-btn" data-order="accept" data-id="' + esc(order.id) + '">接单并开始制作</button>';
      } else if (order.status === 'cooking') {
        actions = '<button type="button" class="primary-btn" data-order="done" data-id="' + esc(order.id) + '">标记已完成</button>';
      } else {
        actions = '<span class="muted-small">已完成 ✓</span>';
      }
    }

    return '<article class="order-card' + (highlightIds.has(order.id) ? ' fresh' : '') +
      '" data-order-card="' + esc(order.id) + '">' +
      '<div class="order-top">' +
        '<div><div class="order-title">' + esc(order.table) + ' 桌 · ' + esc(order.code) + '</div>' +
        '<div class="order-meta">' + (order.customer ? esc(order.customer) + ' · ' : '') + formatTime(order.createdAt) + ' 下单' + '</div></div>' +
        '<span class="status-badge ' + STATUS_CLASS[order.status] + '">' + STATUS_TEXT[order.status] + '</span>' +
      '</div>' +
      '<div class="order-items">' + items + '</div>' +
      '<div class="order-bottom"><span class="order-total">' + money(order.total) + '</span>' +
      '<div class="order-actions">' + actions + '</div></div>' +
      '</article>';
  }

  function sortedOrders() {
    return state.orders.slice().sort(function (a, b) {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (b.status === 'pending' && a.status !== 'pending') return 1;
      return b.createdAt - a.createdAt;
    });
  }

  function renderMyOrders() {
    var table = (state.profile.table || '').trim();
    var list = sortedOrders().filter(function (o) { return !table || o.table === table; });
    if (!list.length) {
      el.myOrders.innerHTML = '<div class="empty-state">还没有订单，选好菜后提交就会显示在这里</div>';
      return;
    }
    el.myOrders.innerHTML = list.map(function (o) { return orderCard(o, true); }).join('');
  }

  function renderMerchantOrders() {
    var list = sortedOrders().filter(function (o) {
      return state.orderFilter === 'all' || o.status === state.orderFilter;
    });
    if (!list.length) {
      el.merchantOrders.innerHTML = '<div class="empty-state">当前没有' +
        (state.orderFilter === 'all' ? '' : STATUS_TEXT[state.orderFilter]) + '订单</div>';
      return;
    }
    el.merchantOrders.innerHTML = list.map(function (o) { return orderCard(o, false); }).join('');
  }

  function renderStats() {
    var today = state.orders.filter(function (o) { return isToday(o.createdAt); });
    el.statOrders.textContent = today.length;
    el.statPending.textContent = state.orders.filter(function (o) { return o.status === 'pending'; }).length;
    el.statRevenue.textContent = money(today.reduce(function (s, o) { return s + o.total; }, 0));
    el.statDishes.textContent = state.dishes.filter(function (d) { return d.available; }).length;
  }

  function renderManageDishes() {
    if (!state.dishes.length) {
      el.manageDishes.innerHTML = '<div class="empty-state">还没有菜品，添加一个吧</div>';
      return;
    }
    el.manageDishes.innerHTML = state.dishes.map(function (d) {
      return '<div class="manage-item' + (d.available ? '' : ' off') + '">' +
        '<span class="manage-emoji">' + esc(d.emoji || '🍲') + '</span>' +
        '<div class="manage-info"><div class="manage-name">' + esc(d.name) + '</div>' +
        '<div class="manage-sub">' + esc(d.category) + ' · ' + money(d.price) + ' · ' + (d.available ? '在售' : '已下架') + '</div></div>' +
        '<div class="manage-btns">' +
          '<button type="button" class="mini-btn" data-dish="edit" data-id="' + esc(d.id) + '">编辑</button>' +
          '<button type="button" class="mini-btn" data-dish="toggle" data-id="' + esc(d.id) + '">' + (d.available ? '下架' : '上架') + '</button>' +
          '<button type="button" class="mini-btn danger" data-dish="delete" data-id="' + esc(d.id) + '">删除</button>' +
        '</div></div>';
    }).join('');
  }

  function renderSoundButton() {
    el.soundToggle.textContent = state.soundEnabled ? '🔔 提示音已开启' : '🔕 提示音已关闭';
    el.soundToggle.classList.toggle('on', state.soundEnabled);
    el.soundToggle.classList.toggle('off', !state.soundEnabled);
    el.soundToggle.setAttribute('aria-pressed', String(state.soundEnabled));
  }

  function renderAll() {
    renderRole();
    renderFilters();
    renderDishes();
    renderCart();
    renderMyOrders();
    renderMerchantOrders();
    renderStats();
    renderManageDishes();
    renderSoundButton();
  }

  function resetDishForm() {
    editingDishId = null;
    el.dishForm.reset();
    el.dishEmoji.value = '🍲';
    el.dishFormTitle.textContent = '添加菜品';
    el.saveDish.textContent = '保存菜品';
    el.cancelEdit.classList.add('hidden');
  }

  function startEditDish(id) {
    var dish = state.dishes.find(function (d) { return d.id === id; });
    if (!dish) return;
    editingDishId = id;
    el.dishName.value = dish.name;
    el.dishPrice.value = dish.price;
    el.dishCategory.value = dish.category;
    el.dishEmoji.value = dish.emoji || '🍲';
    el.dishDesc.value = dish.desc || '';
    el.dishFormTitle.textContent = '编辑菜品';
    el.saveDish.textContent = '保存修改';
    el.cancelEdit.classList.remove('hidden');
    el.dishForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.dishName.focus();
  }

  function showOrderSuccess(order, itemCount) {
    el.successDetail.textContent = '订单号 ' + order.code + ' · ' + order.table + ' 桌 · 共 ' +
      itemCount + ' 种菜品 · 合计 ' + money(order.total);
    el.successModal.classList.remove('hidden');
  }

  function submitOrder() {
    var items = Object.keys(state.cart).filter(function (id) { return state.cart[id] > 0; }).map(function (id) {
      var dish = state.dishes.find(function (d) { return d.id === id; });
      if (!dish) return null;
      return { dishId: dish.id, name: dish.name, price: dish.price, emoji: dish.emoji, qty: state.cart[id] };
    }).filter(Boolean);

    if (!items.length) { toast('请先选择菜品'); return; }

    var d = new Date();
    var code = 'XD' + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') +
      String(Math.floor(Math.random() * 900) + 100);
    var payload = {
      code: code,
      table: (state.profile.table || '').trim() || '未填写',
      customer: (state.profile.guest || '').trim(),
      items: items,
      total: items.reduce(function (s, i) { return s + i.price * i.qty; }, 0)
    };

    withBusy(function () {
      if (staticMode) {
        var localOrder = makeStaticOrder(payload);
        knownOrderIds.add(localOrder.id);
        state.orders.unshift(localOrder);
        state.cart = {};
        persistStatic();
        broadcastStatic();
        renderAll();
        showOrderSuccess(localOrder, items.length);
        toast('订单已保存到本机（静态演示模式）');
        return;
      }
      return api('api/orders', { method: 'POST', body: JSON.stringify(payload) }).then(function (data) {
        var order = data.order;
        knownOrderIds.add(order.id);
        state.orders.unshift(order);
        state.cart = {};
        renderAll();
        showOrderSuccess(order, items.length);
        toast('订单已写入数据库，商家端即将收到');
        return refreshFromServer();
      });
    });
  }

  function updateOrderStatus(id, status) {
    withBusy(function () {
      if (staticMode) {
        var localOrder = state.orders.find(function (o) { return o.id === id; });
        if (!localOrder) return;
        localOrder.status = status;
        localOrder.updatedAt = Date.now();
        persistStatic();
        broadcastStatic();
        renderAll();
        toast(localOrder.code + ' 已更新为「' + STATUS_TEXT[status] + '」');
        return;
      }
      return api('api/orders/' + encodeURIComponent(id), {
        method: 'PATCH',
        body: JSON.stringify({ status: status })
      }).then(function (data) {
        var index = state.orders.findIndex(function (o) { return o.id === data.order.id; });
        if (index >= 0) state.orders[index] = data.order;
        renderAll();
        toast(data.order.code + ' 已更新为「' + STATUS_TEXT[status] + '」');
      });
    });
  }

  function setupInstall() {
    var buttons = [el.installApp, el.bannerInstall];
    function update() {
      var standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
      buttons.forEach(function (btn) { btn.classList.toggle('hidden', standalone && !deferredPrompt); });
    }
    function updateGuideText() {
      if (deferredPrompt) {
        el.installGuideText.textContent = '点击「安装应用」后，它会出现在桌面或应用列表中，和网页共用同一个数据库。';
        el.installConfirm.textContent = '安装应用';
      } else {
        el.installGuideText.textContent = '当前浏览器或预览窗口没有开放自动安装。请复制网址到 Chrome / Edge 打开后安装，或直接下载离线版。';
        el.installConfirm.textContent = '知道了';
      }
    }

    function openGuide() {
      updateGuideText();
      el.installGuide.classList.remove('hidden');
      setTimeout(function () {
        if (!deferredPrompt && !el.installGuide.classList.contains('hidden')) updateGuideText();
      }, 1800);
    }

    buttons.forEach(function (btn) { btn.addEventListener('click', openGuide); });
    el.installConfirm.addEventListener('click', function () {
      el.installGuide.classList.add('hidden');
      if (!deferredPrompt) {
        toast('请在浏览器菜单中选择「安装应用 / 添加到主屏幕」');
        return;
      }
      var prompt = deferredPrompt;
      deferredPrompt = null;
      prompt.prompt();
      prompt.userChoice.then(function (result) {
        toast(result.outcome === 'accepted' ? '正在安装小灶点菜' : '已取消安装');
        update();
      });
    });
    el.closeInstallGuide.addEventListener('click', function () { el.installGuide.classList.add('hidden'); });
    el.installGuide.addEventListener('click', function (e) {
      if (e.target === el.installGuide) el.installGuide.classList.add('hidden');
    });

    function fallbackCopy(text) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('网址已复制：' + text); }
      catch (err) { toast('复制失败，请手动输入：' + text); }
      document.body.removeChild(ta);
    }

    el.copyUrl.addEventListener('click', function () {
      var url = window.location.origin + window.location.pathname;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url)
          .then(function () { toast('网址已复制：' + url); })
          .catch(function () { fallbackCopy(url); });
      } else {
        fallbackCopy(url);
      }
    });

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      promptSeen = true;
      update();
      if (!el.installGuide.classList.contains('hidden')) updateGuideText();
    });
    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      update();
      toast('小灶点菜已安装');
    });
    if (window.matchMedia) {
      var mq = window.matchMedia('(display-mode: standalone)');
      if (mq.addEventListener) mq.addEventListener('change', update);
    }
    update();

    if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
  }

  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll('.role-btn'), function (btn) {
      btn.addEventListener('click', function () {
        state.role = btn.dataset.role;
        renderAll();
      });
    });

    el.categoryFilter.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-category]');
      if (!btn) return;
      state.category = btn.dataset.category;
      renderFilters();
      renderDishes();
    });

    el.dishGrid.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action="add"]');
      if (!btn) return;
      var dish = state.dishes.find(function (d) { return d.id === btn.dataset.id; });
      if (!dish || !dish.available) return;
      state.cart[dish.id] = (state.cart[dish.id] || 0) + 1;
      renderDishes();
      renderCart();
      toast('已加入：' + dish.name);
    });

    el.cartItems.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-cart]');
      if (!btn) return;
      var id = btn.dataset.id;
      if (btn.dataset.cart === 'inc') state.cart[id] = (state.cart[id] || 0) + 1;
      else {
        state.cart[id] = (state.cart[id] || 0) - 1;
        if (state.cart[id] <= 0) delete state.cart[id];
      }
      renderDishes();
      renderCart();
    });

    el.clearCart.addEventListener('click', function () {
      state.cart = {};
      renderDishes();
      renderCart();
      toast('餐盘已清空');
    });

    el.submitOrder.addEventListener('click', submitOrder);
    el.closeModal.addEventListener('click', function () { el.successModal.classList.add('hidden'); });
    el.successModal.addEventListener('click', function (e) {
      if (e.target === el.successModal) el.successModal.classList.add('hidden');
    });

    el.orderFilter.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-filter]');
      if (!btn) return;
      state.orderFilter = btn.dataset.filter;
      renderFilters();
      renderMerchantOrders();
    });

    el.merchantOrders.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-order]');
      if (!btn) return;
      var order = state.orders.find(function (o) { return o.id === btn.dataset.id; });
      if (!order) return;
      if (btn.dataset.order === 'accept' && order.status === 'pending') updateOrderStatus(order.id, 'cooking');
      else if (btn.dataset.order === 'done' && order.status === 'cooking') updateOrderStatus(order.id, 'done');
    });

    el.openDishForm.addEventListener('click', function () {
      el.dishForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.dishName.focus();
    });

    el.cancelEdit.addEventListener('click', resetDishForm);

    el.dishForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = el.dishName.value.trim();
      var price = Number(el.dishPrice.value);
      if (!name) { toast('请填写菜名'); return; }
      if (!isFinite(price) || price <= 0) { toast('请填写有效价格'); return; }

      var payload = {
        name: name,
        price: Math.round(price * 100) / 100,
        category: el.dishCategory.value,
        emoji: el.dishEmoji.value.trim() || '🍲',
        desc: el.dishDesc.value.trim()
      };

      withBusy(function () {
        if (staticMode) {
          var localEditing = editingDishId;
          if (localEditing) {
            var localDish = state.dishes.find(function (d) { return d.id === localEditing; });
            if (localDish) Object.assign(localDish, payload);
          } else {
            state.dishes.unshift(Object.assign({
              id: 'd_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
              available: true,
              createdAt: Date.now()
            }, payload));
          }
          resetDishForm();
          persistStatic();
          broadcastStatic();
          renderAll();
          toast(localEditing ? '菜品已更新' : '新菜品已上架');
          return;
        }
        var editing = editingDishId;
        var existing = editing ? state.dishes.find(function (d) { return d.id === editing; }) : null;
        var request = editing
          ? api('api/dishes/' + encodeURIComponent(editing), {
              method: 'PUT',
              body: JSON.stringify(Object.assign({ available: existing ? existing.available : true }, payload))
            })
          : api('api/dishes', { method: 'POST', body: JSON.stringify(payload) });

        return request.then(function () {
          resetDishForm();
          toast(editing ? '菜品已更新' : '新菜品已上架');
          return refreshFromServer();
        });
      });
    });

    el.manageDishes.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-dish]');
      if (!btn) return;
      var id = btn.dataset.id;
      var dish = state.dishes.find(function (d) { return d.id === id; });
      if (!dish) return;

      if (btn.dataset.dish === 'edit') {
        startEditDish(id);
      } else if (btn.dataset.dish === 'toggle') {
        withBusy(function () {
          if (staticMode) {
            dish.available = !dish.available;
            persistStatic();
            broadcastStatic();
            renderAll();
            toast(dish.name + (dish.available ? ' 已上架' : ' 已下架'));
            return;
          }
          return api('api/dishes/' + encodeURIComponent(id), {
            method: 'PATCH',
            body: JSON.stringify({ available: !dish.available })
          }).then(function () {
            toast(dish.name + (!dish.available ? ' 已上架' : ' 已下架'));
            return refreshFromServer();
          });
        });
      } else if (btn.dataset.dish === 'delete') {
        if (!window.confirm('确定删除「' + dish.name + '」吗？此操作不可恢复。')) return;
        withBusy(function () {
          if (staticMode) {
            state.dishes = state.dishes.filter(function (d) { return d.id !== id; });
            delete state.cart[id];
            if (editingDishId === id) resetDishForm();
            persistStatic();
            broadcastStatic();
            renderAll();
            toast('菜品已删除');
            return;
          }
          return api('api/dishes/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
            delete state.cart[id];
            if (editingDishId === id) resetDishForm();
            toast('菜品已删除');
            return refreshFromServer();
          });
        });
      }
    });

    el.soundToggle.addEventListener('click', function () {
      if (!state.soundEnabled && !ensureAudio()) { toast('当前浏览器不支持提示音'); return; }
      state.soundEnabled = !state.soundEnabled;
      writePref(KEYS.sound, state.soundEnabled);
      renderSoundButton();
      if (state.soundEnabled) {
        playChime();
        toast('提示音已开启，新订单会响铃');
      } else {
        toast('提示音已关闭');
      }
    });

    el.soundTest.addEventListener('click', function () {
      playChime();
      toast('正在试听提示音');
    });

    el.openMerchant.addEventListener('click', function () { window.open('?role=merchant', '_blank'); });
    el.openCustomer.addEventListener('click', function () { window.open('?role=customer', '_blank'); });

    el.tableInput.addEventListener('input', function () {
      state.profile.table = el.tableInput.value;
      writePref(KEYS.profile, state.profile);
      renderMyOrders();
    });

    el.guestInput.addEventListener('input', function () {
      state.profile.guest = el.guestInput.value;
      writePref(KEYS.profile, state.profile);
    });
  }

  function init() {
    el = {
      customerView: $('customer-view'),
      merchantView: $('merchant-view'),
      dbStatus: $('db-status'),
      installApp: $('install-app'),
      bannerInstall: $('banner-install'),
      installGuide: $('install-guide'),
      installGuideText: $('install-guide-text'),
      installConfirm: $('install-confirm'),
      copyUrl: $('copy-url'),
      closeInstallGuide: $('close-install-guide'),
      categoryFilter: $('category-filter'),
      orderFilter: $('order-filter'),
      dishGrid: $('dish-grid'),
      cartItems: $('cart-items'),
      cartCount: $('cart-count'),
      cartTotal: $('cart-total'),
      clearCart: $('clear-cart'),
      submitOrder: $('submit-order'),
      myOrders: $('my-orders'),
      merchantOrders: $('merchant-orders'),
      statOrders: $('stat-orders'),
      statPending: $('stat-pending'),
      statRevenue: $('stat-revenue'),
      statDishes: $('stat-dishes'),
      soundToggle: $('sound-toggle'),
      soundTest: $('sound-test'),
      openDishForm: $('open-dish-form'),
      dishForm: $('dish-form'),
      dishFormTitle: $('dish-form-title'),
      dishName: $('dish-name'),
      dishPrice: $('dish-price'),
      dishCategory: $('dish-category'),
      dishEmoji: $('dish-emoji'),
      dishDesc: $('dish-desc'),
      saveDish: $('save-dish'),
      cancelEdit: $('cancel-edit'),
      manageDishes: $('manage-dishes'),
      tableInput: $('table-input'),
      guestInput: $('guest-input'),
      toast: $('toast'),
      successModal: $('success-modal'),
      successDetail: $('success-detail'),
      closeModal: $('close-modal'),
      openMerchant: $('open-merchant'),
      openCustomer: $('open-customer')
    };

    loadPrefs();
    el.tableInput.value = state.profile.table || '';
    el.guestInput.value = state.profile.guest || '';
    bindEvents();
    setupInstall();
    renderAll();
    loadFromServer();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
