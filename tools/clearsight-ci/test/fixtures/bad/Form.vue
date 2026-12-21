<template>
  <form>
    <img src="/banner.png">
    <img :src="banner" :alt="bannerAlt">
    <input v-model="email" placeholder="Email">
    <input v-model="name" :aria-label="nameLabel">
    <div @click="toggle">Toggle</div>
    <button @click="send"></button>
    <button @click="send">{{ label }}</button>
    <a href="/terms">click here</a>
  </form>
</template>

<script>
export default { data: () => ({ html: '<img src="nope.png">' }) };
</script>
