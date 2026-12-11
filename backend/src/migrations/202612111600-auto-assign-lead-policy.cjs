"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("bot_settings", "auto_assign_on_message", {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn("bot_settings", "auto_assign_after_delay", {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn("bot_settings", "auto_assign_delay_minutes", {
      type: Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 5,
    });
    await queryInterface.addColumn("conversations", "first_client_message_at", {
      type: Sequelize.DATE,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn("conversations", "first_client_message_at");
    await queryInterface.removeColumn("bot_settings", "auto_assign_delay_minutes");
    await queryInterface.removeColumn("bot_settings", "auto_assign_after_delay");
    await queryInterface.removeColumn("bot_settings", "auto_assign_on_message");
  },
};
