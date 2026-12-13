/* =========================================================
   Starting data, used the first time the server runs
   (when data/db.json does not exist yet).
   After that, edit everything from the admin page (/admin).
   ========================================================= */

module.exports = function seed() {
  return {
    settings: {
      restaurantName: "Ember & Oak",
      currency: "$",
      // 0 = Sunday … 6 = Saturday. 24-hour "HH:MM". open/close null = closed.
      hours: [
        { day: 0, label: "Sunday", open: "12:00", close: "23:00" },
        { day: 1, label: "Monday", open: "17:00", close: "22:00" },
        { day: 2, label: "Tuesday", open: "17:00", close: "22:00" },
        { day: 3, label: "Wednesday", open: "17:00", close: "22:00" },
        { day: 4, label: "Thursday", open: "17:00", close: "22:00" },
        { day: 5, label: "Friday", open: "17:00", close: "23:00" },
        { day: 6, label: "Saturday", open: "12:00", close: "23:00" },
      ],
      bookingIntervalMinutes: 30, // slot spacing
      lastBookingBeforeClose: 90, // last slot this many minutes before closing
      minNoticeMinutes: 30, // same-day bookings need this much notice
      maxGuestsPerBooking: 8, // bigger parties are asked to call
      maxCoversPerSlot: 40, // guests seated at once (your room's capacity)
      tableTurnMinutes: 120, // how long a table is held per booking
      bookingWindowDays: 90, // how far ahead people can book
      autoConfirm: false, // true = bookings are confirmed instantly
      closedDates: [], // ["2026-12-25", "2027-01-01"] — holidays etc.
    },

    categories: [
      { id: "starters", label: "Starters" },
      { id: "mains", label: "Mains" },
      { id: "desserts", label: "Desserts" },
      { id: "drinks", label: "Drinks" },
    ],

    menuItems: [
      { id: 1, category: "starters", name: "Hearth Sourdough", price: 7, description: "Baked in the fire each morning, cultured butter, flaky salt.", image: "https://strongarmbaking.com/cdn/shop/files/Country_Sourdough_9e5a3a61-9998-4c6f-ad25-0610f9e49109.jpg?v=1764600722", dietaryTags: ["V"], available: true, sort: 1 },
      { id: 2, category: "starters", name: "Charred Leeks", price: 12, description: "Romesco, toasted hazelnuts, lemon zest.", image: "https://chefstable.sg/preview-images/charred-leeks-with-vinaigrette.jpg", dietaryTags: ["VG", "GF"], available: true, sort: 2 },
      { id: 3, category: "starters", name: "Burrata & Roasted Grapes", price: 15, description: "Aged balsamic, basil oil, grilled bread.", image: "https://ottolenghi.co.uk/cdn/shop/files/Burrata_with_chargrilled_grapes_and_basil.jpg?v=1717600072", dietaryTags: ["V"], available: true, sort: 3 },
      { id: 4, category: "starters", name: "Ember-Roasted Beets", price: 11, description: "Whipped feta, dill, walnut crumb.", image: "https://charlieoven.com/cdn/shop/articles/Ember-Roasted_Beetroot_with_Feta_Icing_Toasted_Walnuts_Chives_520x500_d4a2618c-8238-4a5a-a93b-1d06e2168cfc.jpg?v=1791091312&width=800", dietaryTags: ["V", "GF"], available: true, sort: 4 },
      { id: 5, category: "mains", name: "Oak-Grilled Ribeye", price: 38, description: "Dry-aged 300 g, bone marrow butter, smoked potatoes.", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQAVLTqunL8QDGTwzj-iWKmoyIevcHCcYTODySZ_JoSd0l3X33T_0qnxfLp&s=10", dietaryTags: ["GF", "Signature"], available: true, sort: 5 },
      { id: 6, category: "mains", name: "Whole Sea Bream", price: 32, description: "Salsa verde, charred lemon, shaved fennel.", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQdarVTRe_4VhzFu5VQcr_UOqpqWfd_8k1g4Sqk85o-0WtM0dycseB8AVAs&s=10", dietaryTags: ["GF"], available: true, sort: 6 },
      { id: 7, category: "mains", name: "Fire-Roasted Half Chicken", price: 27, description: "Brined overnight, garlic yoghurt, chilli oil, herbs.", image: "https://www.maplewindfarm.com/cdn/shop/articles/roasted-half-chicken-5.jpg?v=1717354493", dietaryTags: ["GF", "Spicy"], available: true, sort: 7 },
      { id: 8, category: "mains", name: "Wild Mushroom Risotto", price: 24, description: "Smoked parmesan, thyme, crispy shallots.", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTsBrtlb8-FbCAAWYX0Qugt6CKBKYc_sJhGK4Bym3WKbg&s=10", dietaryTags: ["V", "GF"], available: true, sort: 8 },
      { id: 9, category: "desserts", name: "Burnt Basque Cheesecake", price: 11, description: "Caramelised top, seasonal fruit compote.", image: "https://www.cookrepublic.com/wp-content/uploads/2023/03/preview-newsletter6.jpg", dietaryTags: ["V", "Signature"], available: true, sort: 9 },
      { id: 10, category: "desserts", name: "Fire-Baked Apple", price: 10, description: "Brown butter crumble, vanilla ice cream.", image: "https://d21klxpge3tttg.cloudfront.net/wp-content/uploads/2022/09/FIRE-ROASTED-APPLES-093022.jpg", dietaryTags: ["V"], available: true, sort: 10 },
      { id: 11, category: "desserts", name: "Dark Chocolate Tart", price: 12, description: "Smoked sea salt, crème fraîche.", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTKFwywM_nVqvEFSC9hmX3NmpIeuh0WgyBzpnE5Izk4LDFEA-GdYGGz7Sf0&s=10", dietaryTags: ["V"], available: true, sort: 11 },
      { id: 12, category: "drinks", name: "Wine by the Glass", price: 10, description: "A rotating list from small producers — ask your server.", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcRwy-mVfE77UnRT13p_KO1Y8R7m_gJb_CnB62vB42mk6BsyRC7JBSsosx0&s=10", dietaryTags: ["VG"], available: true, sort: 12 },
      { id: 13, category: "drinks", name: "Smoked Old Fashioned", price: 14, description: "Bourbon, oak smoke, orange peel.", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcRGvPDEweMH_vlYykCurrZQ-EcNt1v0WHYd98Kw7cwvgCqlXouLW3NkLQkm&s=10", dietaryTags: ["Signature"], available: true, sort: 13 },
      { id: 14, category: "drinks", name: "Charred Lemonade", price: 6, description: "Grilled lemons, rosemary, sparkling water.", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTn1GbTNRrcTlg4TN9JNS6XTdlHDk8OyAa8JIxMG5Dlmg&s=10", dietaryTags: ["VG", "GF"], available: true, sort: 14 },
    ],

    reservations: [],
  };
};
